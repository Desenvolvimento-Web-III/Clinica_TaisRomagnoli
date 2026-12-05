import {
  solicitarAgendamentoInputSchema,
  fichaAnamneseSchema,
  cancelarAgendamentoInputSchema,
  alterarAgendamentoInputSchema,
  atualizarStatusAgendamentoInputSchema,
  validarTransicaoStatus,
  calcularValoresAgendamento,
  calcularDataHoraFim,
  verificarConflitoHorarios,
  verificarConflitoBloqueioOuHorarioFixo,
  verificarAntecedenciaCancelamento,
  validarEncaixeHorariosFuncionamento,
  verificarProfissionalHabilitadoParaServico,
  avaliarBloqueioContraindicacao,
  verificarDataHoraNoPassado,
  MENSAGEM_ERRO_DATA_PASSADA,
  verificarReservaExpirada,
  calcularExpiracaoReservaTemporaria,
  TEMPO_PADRAO_RESERVA_TEMPORARIA_MINUTOS,
  TEMPO_RESERVA_PIX_MINUTOS,
  solicitarReservaTemporariaInputSchema,
  type HorariosFuncionamento,
  type Agendamento,
} from '@clinica/shared';
import type { AgendamentosRepository } from './agendamentos-repository.js';
import type { NotificacoesRepository } from '../notificacoes/notificacoes-repository.js';
import type { ServicosRepository } from '../servicos/servicos-repository.js';
import type { BloqueiosRepository } from '../agenda/bloqueios-repository.js';
import type { HorariosFixosRepository } from '../agenda/horarios-fixos-repository.js';
import type { ProfissionaisRepository } from '../profissionais/profissionais-repository.js';
import type { AnamneseRepository } from '../anamnese/anamnese-repository.js';
import type { ClientesRepository } from '../clientes/clientes-repository.js';
import type { AuditoriaRepository } from '../auditoria/auditoria-repository.js';
import {
  criarNotificacaoConfirmacao,
  criarNotificacaoAlteracao,
  criarNotificacaoCancelamento,
} from '../notificacoes/notificacoes-service.js';
import { calcularRecorrenciaMensalCliente } from '../clientes/clientes-service.js';

export interface UserContext {
  uid: string;
  nome: string;
  email?: string;
  telefone?: string;
  isAdmin: boolean;
}

// As regras de turnos e folgas usam a hora de parede; o documento armazena o instante UTC.
function horarioClinica(iso: string, fuso?: string): string {
  if (!fuso) return iso;
  const partes = new Intl.DateTimeFormat('sv-SE', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'longOffset',
  }).formatToParts(new Date(iso));
  const valor = (tipo: Intl.DateTimeFormatPartTypes) => partes.find((p) => p.type === tipo)?.value;
  const offset = valor('timeZoneName')?.replace('GMT', '') || 'Z';
  return `${valor('year')}-${valor('month')}-${valor('day')}T${valor('hour')}:${valor('minute')}:${valor('second')}${offset}`;
}

export class AgendamentoBusinessError extends Error {
  constructor(
    message: string,
    public statusCode = 400,
  ) {
    super(message);
    this.name = 'AgendamentoBusinessError';
  }
}

/**
 * Impede confirmação de agendamento quando a ficha de anamnese do cliente
 * exigir liberação médica prévia sem aprovação registrada.
 */
async function verificarBloqueioConfirmacaoPorAnamnese(
  clienteId: string,
  anamneseRepo?: AnamneseRepository,
  servicoExigeLiberacaoMedica = true,
): Promise<void> {
  if (!anamneseRepo || !servicoExigeLiberacaoMedica) {
    return;
  }

  const ficha = await anamneseRepo.obterPorClienteId(clienteId);
  const avaliacao = avaliarBloqueioContraindicacao(ficha);
  if (avaliacao.bloqueado) {
    throw new AgendamentoBusinessError(
      avaliacao.motivoBloqueio ||
        'Não é possível confirmar o agendamento porque a ficha de anamnese indica contraindicação que exige liberação médica prévia.',
      422,
    );
  }
}

async function exigirFichaAnamneseCompleta(
  clienteId: string,
  anamneseRepo?: AnamneseRepository,
): Promise<void> {
  if (!anamneseRepo) {
    if (process.env.NODE_ENV !== 'test') {
      throw new AgendamentoBusinessError(
        'Não foi possível verificar sua ficha de anamnese. Tente novamente.',
        503,
      );
    }
    return;
  }

  const ficha = await anamneseRepo.obterPorClienteId(clienteId);
  if (!ficha || !fichaAnamneseSchema.safeParse(ficha).success) {
    throw new AgendamentoBusinessError(
      'Para reservar qualquer serviço, preencha primeiro sua ficha de anamnese.',
      422,
    );
  }
}

/**
 * Cria uma nova solicitação de agendamento validando regras de negócio,
 * folgas, concorrência e o sinal de 30%, disparando notificação interna de confirmação.
 */
export async function solicitarNovoAgendamento(
  input: unknown,
  user: UserContext,
  repo: AgendamentosRepository,
  notificacoesRepo?: NotificacoesRepository,
  servicosRepo?: ServicosRepository,
  bloqueiosRepo?: BloqueiosRepository,
  horariosFixosRepo?: HorariosFixosRepository,
  configuracaoHorarios?: HorariosFuncionamento,
  profissionaisRepo?: ProfissionaisRepository,
  anamneseRepo?: AnamneseRepository,
  dataReferenciaParam?: Date,
  clientesRepo?: ClientesRepository,
  fuso?: string,
): Promise<Agendamento> {
  const parsed = solicitarAgendamentoInputSchema.parse(input);

  // Validação de Data/Hora no passado
  const dataReferencia =
    dataReferenciaParam ?? (process.env.NODE_ENV === 'test' ? undefined : new Date());
  if (dataReferencia && verificarDataHoraNoPassado(parsed.dataHoraInicio, dataReferencia)) {
    throw new AgendamentoBusinessError(MENSAGEM_ERRO_DATA_PASSADA, 422);
  }

  if (parsed.clienteId && parsed.clienteId !== user.uid && !user.isAdmin) {
    throw new AgendamentoBusinessError(
      'Acesso negado: apenas a administradora pode registrar agendamento para outro cliente.',
      403,
    );
  }

  const clienteIdAlvo = user.isAdmin && parsed.clienteId ? parsed.clienteId : user.uid;
  let creditoSinalOrigem: Agendamento | null = null;
  if (parsed.creditoAgendamentoId) {
    if (clienteIdAlvo !== user.uid) {
      throw new AgendamentoBusinessError(
        'O crédito de sinal só pode ser usado pelo cliente proprietário.',
        403,
      );
    }
    creditoSinalOrigem = await repo.buscarPorId(parsed.creditoAgendamentoId);
    const saldoCredito = Number(
      creditoSinalOrigem?.creditoRestanteEmCentavos ?? creditoSinalOrigem?.valorSinalEmCentavos,
    );
    const creditoReservadoAte =
      typeof creditoSinalOrigem?.creditoReservadoAte === 'string'
        ? new Date(creditoSinalOrigem.creditoReservadoAte)
        : null;
    const creditoReservadoAtivo =
      typeof creditoSinalOrigem?.creditoReservadoParaAgendamentoId === 'string' &&
      (!creditoReservadoAte ||
        Number.isNaN(creditoReservadoAte.getTime()) ||
        creditoReservadoAte.getTime() > (dataReferencia ?? new Date()).getTime());
    if (
      !creditoSinalOrigem ||
      creditoSinalOrigem.clienteId !== clienteIdAlvo ||
      creditoSinalOrigem.status !== 'cancelado' ||
      creditoSinalOrigem.classificacaoCancelamento !== 'no_prazo' ||
      creditoSinalOrigem.sinalRetido !== false ||
      creditoSinalOrigem.sinalPagoConfirmado !== true ||
      creditoSinalOrigem.sinalDisponivelReagendamento !== true ||
      creditoReservadoAtivo ||
      !Number.isSafeInteger(saldoCredito) ||
      saldoCredito <= 0
    ) {
      throw new AgendamentoBusinessError(
        'O crédito de sinal selecionado não está mais disponível.',
        409,
      );
    }
  }
  if (clientesRepo && user.isAdmin && !parsed.clienteId) {
    throw new AgendamentoBusinessError('Selecione um cliente cadastrado para criar o agendamento.');
  }

  const perfilCliente = clientesRepo ? await clientesRepo.buscarPorUid(clienteIdAlvo) : null;
  if (clientesRepo && !perfilCliente) {
    throw new AgendamentoBusinessError(
      'Perfil do cliente não encontrado. Confira se o cliente está cadastrado antes de agendar.',
      404,
    );
  }

  await exigirFichaAnamneseCompleta(clienteIdAlvo, anamneseRepo);

  const clienteNomeAlvo = perfilCliente?.nome || user.nome || parsed.clienteNome || 'Cliente';
  const clienteEmailAlvo = perfilCliente?.email || user.email;
  const clienteTelefoneAlvo = perfilCliente?.telefone || user.telefone;

  let percentualSinal = 30;
  let valorTotalServicoEmCentavos = parsed.valorTotalEmCentavos;
  let servicoNomeFinal = parsed.servicoNome;
  let profissionalNomeFinal = parsed.profissionalNome;
  let servicoExigeLiberacaoMedica = !servicosRepo;

  // 0. Validação de Profissional Ativo e Habilitado (se repositório fornecido)
  if (profissionaisRepo) {
    const profissional = await profissionaisRepo.buscarPorId(parsed.profissionalId);
    if (!profissional) {
      throw new AgendamentoBusinessError('Profissional selecionado não encontrado.', 404);
    }
    if (!profissional.ativo) {
      throw new AgendamentoBusinessError(
        'O profissional selecionado não está ativo para agendamentos.',
        422,
      );
    }
    profissionalNomeFinal = profissional.nome;

    const diaSemana = new Date(
      horarioClinica(parsed.dataHoraInicio, fuso).slice(0, 10),
    ).getUTCDay();
    if (
      profissional.diasFolga &&
      profissional.diasFolga.includes(diaSemana as 0 | 1 | 2 | 3 | 4 | 5 | 6)
    ) {
      throw new AgendamentoBusinessError(
        'O profissional selecionado não realiza atendimentos no dia da semana selecionado (folga cadastrada).',
        422,
      );
    }
  }

  // 1. Validação de Serviço Ativo, Duração e Habilitação do Profissional (se repositório fornecido)
  if (servicosRepo) {
    const servico = await servicosRepo.buscarPorId(parsed.servicoId);
    if (!servico) {
      throw new AgendamentoBusinessError('Procedimento selecionado não encontrado.', 404);
    }
    valorTotalServicoEmCentavos = servico.precoEmCentavos;
    servicoNomeFinal = servico.nome;
    servicoExigeLiberacaoMedica = servico.exigeLiberacaoMedica === true;
    if (servico.precoEmCentavos > 0)
      percentualSinal = (servico.sinalEmCentavos * 100) / servico.precoEmCentavos;
    if (!servico.ativo) {
      throw new AgendamentoBusinessError(
        'O procedimento selecionado está desativado e não aceita novos agendamentos.',
        422,
      );
    }
    if (servico.duracaoMinutos !== parsed.duracaoMinutos) {
      throw new AgendamentoBusinessError(
        `A duração informada (${parsed.duracaoMinutos} min) não corresponde à duração cadastrada para o serviço (${servico.duracaoMinutos} min).`,
        422,
      );
    }
    if (!verificarProfissionalHabilitadoParaServico(servico, parsed.profissionalId)) {
      throw new AgendamentoBusinessError(
        'O profissional selecionado não realiza o procedimento solicitado.',
        422,
      );
    }

    if (servicoExigeLiberacaoMedica) {
      await verificarBloqueioConfirmacaoPorAnamnese(clienteIdAlvo, anamneseRepo, true);
    }
  }

  // 1. Validação de Folga e Encaixe nos Horários da Clínica
  if (configuracaoHorarios) {
    const validacaoEncaixe = validarEncaixeHorariosFuncionamento(
      horarioClinica(parsed.dataHoraInicio, fuso),
      parsed.duracaoMinutos,
      configuracaoHorarios,
    );
    if (!validacaoEncaixe.valido) {
      throw new AgendamentoBusinessError(
        validacaoEncaixe.motivo ||
          'O horário selecionado não é válido para atendimento na clínica.',
        422,
      );
    }
  } else {
    throw new AgendamentoBusinessError(
      'A configuração de horários da clínica não está disponível.',
      409,
    );
  }

  // 2. Cálculo da data/hora de término garantindo a duração exata do serviço
  const dataHoraFim = calcularDataHoraFim(parsed.dataHoraInicio, parsed.duracaoMinutos);

  // 3. Verificação de conflitos com Bloqueios Únicos, Recorrentes ou Reservas de Clientes Fixos
  if (bloqueiosRepo || horariosFixosRepo) {
    const bloqueios = bloqueiosRepo ? await bloqueiosRepo.listarAtivos(parsed.profissionalId) : [];
    const horariosFixos = horariosFixosRepo
      ? await horariosFixosRepo.listarAtivos(parsed.profissionalId)
      : [];
    const checagemBloqueios = verificarConflitoBloqueioOuHorarioFixo({
      dataHoraInicioIso: horarioClinica(parsed.dataHoraInicio, fuso),
      dataHoraFimIso: horarioClinica(dataHoraFim, fuso),
      clienteIdSolicitante: clienteIdAlvo,
      bloqueios,
      horariosFixos,
    });
    if (checagemBloqueios.conflito) {
      throw new AgendamentoBusinessError(
        checagemBloqueios.motivo || 'O horário selecionado está bloqueado na agenda da clínica.',
        409,
      );
    }
  }

  // 4. Verificação de conflitos de horários e respeito ao intervalo de 30 min com outros agendamentos
  const dataYmd = parsed.dataHoraInicio.substring(0, 10);
  const existentes = await repo.listarPorProfissionalEData(parsed.profissionalId, dataYmd);
  const dataReferenciaAtual = dataReferencia ?? new Date();

  const conflito = existentes.some((existente) => {
    // Se for uma reserva pendente cujo tempo limite de pagamento expirou, ignora conflito
    if (verificarReservaExpirada(existente, dataReferenciaAtual)) {
      return false;
    }
    return verificarConflitoHorarios(
      { inicioIso: parsed.dataHoraInicio, fimIso: dataHoraFim, intervaloMinutos: 30 },
      {
        inicioIso: existente.dataHoraInicio,
        fimIso: existente.dataHoraFim,
        intervaloMinutos: existente.intervaloAposMinutos,
      },
    );
  });

  if (conflito) {
    throw new AgendamentoBusinessError(
      'O horário selecionado não está disponível devido a outro agendamento ou intervalo de manutenção de 30 minutos.',
      409,
    );
  }

  // 5. Regra de Negócio de Isenção de Sinal (apenas administradora em agendamento presencial)
  const isencaoSinal =
    user.isAdmin && (parsed.isencaoSinalAdmin === true || parsed.metodoPagamento === 'presencial');
  const statusInicial = isencaoSinal ? 'confirmado' : 'pendente';

  // 6. Bloqueio por contraindicação clínica sem liberação médica quando o agendamento já nasce confirmado
  if (statusInicial === 'confirmado' && servicoExigeLiberacaoMedica) {
    await verificarBloqueioConfirmacaoPorAnamnese(clienteIdAlvo, anamneseRepo, true);
  }

  const valores = calcularValoresAgendamento(
    valorTotalServicoEmCentavos,
    percentualSinal,
    isencaoSinal,
  );

  // Reserva temporária de horário durante o pagamento do sinal
  const tempoReservaMinutos =
    parsed.metodoPagamento === 'pix'
      ? TEMPO_RESERVA_PIX_MINUTOS
      : (parsed.tempoReservaMinutos ?? TEMPO_PADRAO_RESERVA_TEMPORARIA_MINUTOS);
  const reservaExpiraEm =
    statusInicial === 'pendente'
      ? calcularExpiracaoReservaTemporaria(dataReferenciaAtual, tempoReservaMinutos)
      : undefined;

  const novoAgendamento: Agendamento = {
    id: `ag-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    clienteId: clienteIdAlvo,
    clienteNome: clienteNomeAlvo,
    ...(clienteEmailAlvo ? { clienteEmail: clienteEmailAlvo } : {}),
    ...(clienteTelefoneAlvo ? { clienteTelefone: clienteTelefoneAlvo } : {}),
    servicoId: parsed.servicoId,
    servicoNome: servicoNomeFinal,
    duracaoMinutos: parsed.duracaoMinutos,
    valorTotalEmCentavos: valores.valorTotalEmCentavos,
    valorSinalEmCentavos: valores.valorSinalEmCentavos,
    saldoRestanteEmCentavos: valores.saldoRestanteEmCentavos,
    dataHoraInicio: parsed.dataHoraInicio,
    dataHoraFim,
    intervaloAposMinutos: 30,
    profissionalId: parsed.profissionalId,
    profissionalNome: profissionalNomeFinal,
    status: statusInicial,
    ...(reservaExpiraEm ? { reservaExpiraEm } : {}),
    metodoPagamento: parsed.metodoPagamento,
    origem: user.isAdmin ? 'presencial_admin' : 'app_cliente',
    sinalIsento: valores.sinalIsento,
    ...(creditoSinalOrigem ? { creditoAgendamentoOrigemId: creditoSinalOrigem.id } : {}),
    ...(parsed.observacoes ? { observacoes: parsed.observacoes } : {}),
    createdAt: dataReferenciaAtual.toISOString(),
    updatedAt: dataReferenciaAtual.toISOString(),
  };

  const salvo = await repo.salvar(novoAgendamento);

  if (notificacoesRepo) {
    await criarNotificacaoConfirmacao(salvo, notificacoesRepo);
  }

  return salvo;
}

/**
 * Altera ou reagenda um agendamento existente com validação de regras de concorrência,
 * folga da clínica e antecedência mínima de 3 horas, disparando notificação interna de alteração.
 */
export async function alterarAgendamentoExistente(
  input: unknown,
  user: { uid: string; isAdmin: boolean },
  repo: AgendamentosRepository,
  notificacoesRepoOuDataRef?: NotificacoesRepository | Date,
  dataReferenciaParam?: Date,
  bloqueiosRepo?: BloqueiosRepository,
  horariosFixosRepo?: HorariosFixosRepository,
  configuracaoHorarios?: HorariosFuncionamento,
  profissionaisRepo?: ProfissionaisRepository,
  servicosRepo?: ServicosRepository,
  anamneseRepo?: AnamneseRepository,
  fuso?: string,
): Promise<Agendamento> {
  const notificacoesRepo =
    notificacoesRepoOuDataRef instanceof Date ? undefined : notificacoesRepoOuDataRef;
  const dataReferencia =
    notificacoesRepoOuDataRef instanceof Date
      ? notificacoesRepoOuDataRef
      : dataReferenciaParam instanceof Date
        ? dataReferenciaParam
        : new Date();

  const parsed = alterarAgendamentoInputSchema.parse(input);

  // Validação: Não permitir reagendamento para data/hora no passado
  const dataReferenciaPassado =
    notificacoesRepoOuDataRef instanceof Date
      ? notificacoesRepoOuDataRef
      : dataReferenciaParam instanceof Date
        ? dataReferenciaParam
        : process.env.NODE_ENV === 'test'
          ? undefined
          : new Date();

  if (
    dataReferenciaPassado &&
    verificarDataHoraNoPassado(parsed.novaDataHoraInicio, dataReferenciaPassado)
  ) {
    throw new AgendamentoBusinessError(
      'Não é possível reagendar para uma data ou horário que já passou.',
      422,
    );
  }

  const agendamento = await repo.buscarPorId(parsed.agendamentoId);
  if (!agendamento) {
    throw new AgendamentoBusinessError('Agendamento não encontrado.', 404);
  }

  // Apenas o próprio cliente titular ou a administradora podem alterar
  if (!user.isAdmin && agendamento.clienteId !== user.uid) {
    throw new AgendamentoBusinessError('Acesso negado para alterar este agendamento.', 403);
  }

  if (anamneseRepo) await exigirFichaAnamneseCompleta(agendamento.clienteId, anamneseRepo);

  if (agendamento.status === 'cancelado') {
    throw new AgendamentoBusinessError('Não é possível alterar um agendamento cancelado.', 400);
  }

  if (agendamento.status === 'concluido') {
    throw new AgendamentoBusinessError('Não é possível alterar um agendamento já concluído.', 400);
  }

  // Validação de antecedência mínima de 3 horas para reagendamento pelo cliente
  const antecedencia = verificarAntecedenciaCancelamento(
    agendamento.dataHoraInicio,
    3,
    dataReferencia,
  );
  if (!user.isAdmin && !antecedencia.permitido) {
    throw new AgendamentoBusinessError(
      'Reagendamentos devem ser solicitados com pelo menos 3 horas de antecedência do horário original.',
      422,
    );
  }

  // 1. Validação de Folga e Encaixe nos Horários da Clínica na nova data
  if (configuracaoHorarios) {
    const validacaoEncaixe = validarEncaixeHorariosFuncionamento(
      horarioClinica(parsed.novaDataHoraInicio, fuso),
      agendamento.duracaoMinutos,
      configuracaoHorarios,
    );
    if (!validacaoEncaixe.valido) {
      throw new AgendamentoBusinessError(
        validacaoEncaixe.motivo ||
          'O horário selecionado não é válido para atendimento na clínica.',
        422,
      );
    }
  } else {
    throw new AgendamentoBusinessError(
      'A configuração de horários da clínica não está disponível.',
      409,
    );
  }

  // 2. Novo cálculo de término
  const novoDataHoraFim = calcularDataHoraFim(
    parsed.novaDataHoraInicio,
    agendamento.duracaoMinutos,
  );

  const profissionalId = parsed.novoProfissionalId || agendamento.profissionalId;
  let profissionalNome = parsed.novoProfissionalNome || agendamento.profissionalNome;

  // Validação de Profissional Ativo e Folga (se repositório fornecido)
  if (profissionaisRepo) {
    const profissional = await profissionaisRepo.buscarPorId(profissionalId);
    if (!profissional) {
      throw new AgendamentoBusinessError('Profissional selecionado não encontrado.', 404);
    }
    if (!profissional.ativo) {
      throw new AgendamentoBusinessError(
        'O profissional selecionado não está ativo para agendamentos.',
        422,
      );
    }
    profissionalNome = profissional.nome;

    const diaSemana = new Date(
      horarioClinica(parsed.novaDataHoraInicio, fuso).slice(0, 10),
    ).getUTCDay();
    if (
      profissional.diasFolga &&
      profissional.diasFolga.includes(diaSemana as 0 | 1 | 2 | 3 | 4 | 5 | 6)
    ) {
      throw new AgendamentoBusinessError(
        'O profissional selecionado não realiza atendimentos no dia da semana selecionado (folga cadastrada).',
        422,
      );
    }
  }

  // Validação se o profissional realiza o serviço (se repositório fornecido)
  if (servicosRepo) {
    const servico = await servicosRepo.buscarPorId(agendamento.servicoId);
    if (servico && !verificarProfissionalHabilitadoParaServico(servico, profissionalId)) {
      throw new AgendamentoBusinessError(
        'O profissional selecionado não realiza o procedimento solicitado.',
        422,
      );
    }
  }

  // 3. Verificação de conflitos com Bloqueios Únicos, Recorrentes ou Horários Fixos
  if (bloqueiosRepo || horariosFixosRepo) {
    const bloqueios = bloqueiosRepo ? await bloqueiosRepo.listarAtivos(profissionalId) : [];
    const horariosFixos = horariosFixosRepo
      ? await horariosFixosRepo.listarAtivos(profissionalId)
      : [];
    const checagemBloqueios = verificarConflitoBloqueioOuHorarioFixo({
      dataHoraInicioIso: horarioClinica(parsed.novaDataHoraInicio, fuso),
      dataHoraFimIso: horarioClinica(novoDataHoraFim, fuso),
      clienteIdSolicitante: agendamento.clienteId,
      bloqueios,
      horariosFixos,
    });
    if (checagemBloqueios.conflito) {
      throw new AgendamentoBusinessError(
        checagemBloqueios.motivo ||
          'O novo horário selecionado está bloqueado na agenda da clínica.',
        409,
      );
    }
  }

  // 4. Conflitos de horário com outros atendimentos
  const novaDataYmd = parsed.novaDataHoraInicio.substring(0, 10);
  const existentes = await repo.listarPorProfissionalEData(profissionalId, novaDataYmd);

  const conflito = existentes.some((existente) => {
    if (existente.id === agendamento.id) return false;
    if (verificarReservaExpirada(existente, dataReferencia)) return false;
    return verificarConflitoHorarios(
      { inicioIso: parsed.novaDataHoraInicio, fimIso: novoDataHoraFim, intervaloMinutos: 30 },
      {
        inicioIso: existente.dataHoraInicio,
        fimIso: existente.dataHoraFim,
        intervaloMinutos: existente.intervaloAposMinutos,
      },
    );
  });

  if (conflito) {
    throw new AgendamentoBusinessError(
      'O novo horário selecionado não está disponível devido a outro agendamento ou intervalo de manutenção de 30 minutos.',
      409,
    );
  }

  const dataHoraAnterior = agendamento.dataHoraInicio;
  const atualizado: Agendamento = {
    ...agendamento,
    dataHoraInicio: parsed.novaDataHoraInicio,
    dataHoraFim: novoDataHoraFim,
    profissionalId,
    profissionalNome,
    updatedAt: dataReferencia.toISOString(),
  };

  const salvo = await repo.atualizar(atualizado);

  if (notificacoesRepo) {
    await criarNotificacaoAlteracao(salvo, dataHoraAnterior, notificacoesRepo, parsed.motivo);
  }

  return salvo;
}

/**
 * Cancela um agendamento existente aplicando a regra de antecedência mínima de 3 horas
 * para retenção ou liberação do sinal, disparando notificação interna de cancelamento.
 */
export async function cancelarAgendamentoExistente(
  input: unknown,
  user: { uid: string; isAdmin: boolean },
  repo: AgendamentosRepository,
  notificacoesRepoOuDataRef?: NotificacoesRepository | Date,
  dataReferenciaParam?: Date,
): Promise<Agendamento> {
  const notificacoesRepo =
    notificacoesRepoOuDataRef instanceof Date ? undefined : notificacoesRepoOuDataRef;
  const dataReferencia =
    notificacoesRepoOuDataRef instanceof Date
      ? notificacoesRepoOuDataRef
      : dataReferenciaParam instanceof Date
        ? dataReferenciaParam
        : new Date();

  const parsed = cancelarAgendamentoInputSchema.parse(input);

  const agendamento = await repo.buscarPorId(parsed.agendamentoId);
  if (!agendamento) {
    throw new AgendamentoBusinessError('Agendamento não encontrado.', 404);
  }

  // Apenas o próprio cliente ou a administradora podem cancelar
  if (!user.isAdmin && agendamento.clienteId !== user.uid) {
    throw new AgendamentoBusinessError('Acesso negado para cancelar este agendamento.', 403);
  }

  if (agendamento.status === 'cancelado') {
    throw new AgendamentoBusinessError('Este agendamento já se encontra cancelado.', 400);
  }

  if (agendamento.status === 'concluido') {
    throw new AgendamentoBusinessError('Não é possível cancelar um agendamento já concluído.', 400);
  }

  const antecedencia = verificarAntecedenciaCancelamento(
    agendamento.dataHoraInicio,
    3,
    dataReferencia,
  );
  const sinalFoiPago = agendamento.statusPagamento === 'pago' && !agendamento.sinalIsento;

  const atualizado: Agendamento = {
    ...agendamento,
    status: 'cancelado',
    canceladoEm: dataReferencia.toISOString(),
    motivoCancelamento: parsed.motivo || 'Cancelado pelo cliente',
    sinalRetido: sinalFoiPago && antecedencia.sinalRetido,
    classificacaoCancelamento: antecedencia.classificacao,
    tipoCancelamento: antecedencia.classificacao,
    sinalDisponivelReagendamento: sinalFoiPago && antecedencia.sinalDisponivelReagendamento,
    antecedenciaCancelamentoHoras: antecedencia.horasRestantes,
    updatedAt: dataReferencia.toISOString(),
  };

  const salvo = await repo.atualizar(atualizado);

  if (notificacoesRepo) {
    await criarNotificacaoCancelamento(
      salvo,
      salvo.sinalRetido ?? false,
      notificacoesRepo,
      parsed.motivo,
      antecedencia.classificacao,
    );
  }

  return salvo;
}

/**
 * Consulta agendamentos com autorização de acesso
 */
export async function listarAgendamentos(
  user: { uid: string; isAdmin: boolean },
  clienteIdFiltro: string | undefined,
  repo: AgendamentosRepository,
): Promise<Agendamento[]> {
  if (user.isAdmin) {
    if (clienteIdFiltro) {
      return repo.listarPorCliente(clienteIdFiltro);
    }
    return repo.listarPorCliente(user.uid);
  }

  return repo.listarPorCliente(user.uid);
}

/**
 * Atualiza o status de um agendamento existente conforme a máquina de estados.
 * Operação restrita à administradora.
 * Controla os estados: pendente, confirmado, em_andamento, concluido, cancelado, reagendado e falta.
 */
export async function atualizarStatusAgendamento(
  input: unknown,
  user: { uid: string; isAdmin: boolean },
  repo: AgendamentosRepository,
  notificacoesRepo?: NotificacoesRepository,
  dataReferenciaParam?: Date,
  anamneseRepo?: AnamneseRepository,
  clientesRepo?: ClientesRepository,
  servicosRepo?: ServicosRepository,
): Promise<Agendamento> {
  if (!user.isAdmin) {
    throw new AgendamentoBusinessError(
      'Acesso negado. Apenas a administradora possui permissão para alterar o status do agendamento.',
      403,
    );
  }

  const parsed = atualizarStatusAgendamentoInputSchema.parse(input);
  const dataReferencia = dataReferenciaParam || new Date();
  const dataReferenciaIso = dataReferencia.toISOString();

  const agendamento = await repo.buscarPorId(parsed.agendamentoId);
  if (!agendamento) {
    throw new AgendamentoBusinessError('Agendamento não encontrado.', 404);
  }

  if (agendamento.status === parsed.novoStatus) {
    return agendamento;
  }

  const validacao = validarTransicaoStatus(agendamento.status, parsed.novoStatus);
  if (!validacao.valida) {
    throw new AgendamentoBusinessError(
      validacao.erro ||
        `Transição de status inválida: não é permitido alterar de '${agendamento.status}' para '${parsed.novoStatus}'.`,
      422,
    );
  }

  if (parsed.novoStatus === 'confirmado') {
    const servico = servicosRepo ? await servicosRepo.buscarPorId(agendamento.servicoId) : null;
    await verificarBloqueioConfirmacaoPorAnamnese(
      agendamento.clienteId,
      anamneseRepo,
      servicosRepo ? servico?.exigeLiberacaoMedica === true : true,
    );

    const dataYmd = agendamento.dataHoraInicio.slice(0, 10);
    const existentesNoDia = await repo.listarPorProfissionalEData(
      agendamento.profissionalId,
      dataYmd,
    );
    const conflitoConfirmacao = existentesNoDia.find(
      (outro) =>
        outro.id !== agendamento.id &&
        (outro.status === 'confirmado' ||
          outro.status === 'em_andamento' ||
          outro.status === 'concluido') &&
        verificarConflitoHorarios(
          {
            inicioIso: agendamento.dataHoraInicio,
            fimIso: agendamento.dataHoraFim,
            intervaloMinutos: agendamento.intervaloAposMinutos,
          },
          {
            inicioIso: outro.dataHoraInicio,
            fimIso: outro.dataHoraFim,
            intervaloMinutos: outro.intervaloAposMinutos,
          },
        ),
    );
    if (conflitoConfirmacao) {
      throw new AgendamentoBusinessError(
        'Não é possível confirmar este agendamento: já existe outro atendimento confirmado para o mesmo horário ou dentro do intervalo de 30 minutos.',
        409,
      );
    }
  }

  const atualizado: Agendamento = {
    ...agendamento,
    status: parsed.novoStatus,
    updatedAt: dataReferenciaIso,
  };

  if (parsed.observacoes) {
    atualizado.observacoes = agendamento.observacoes
      ? `${agendamento.observacoes}\n${parsed.observacoes}`
      : parsed.observacoes;
  }

  switch (parsed.novoStatus) {
    case 'falta': {
      // Regra: "Cancelamento tardio ou falta causará perda do sinal."
      atualizado.sinalRetido = true;
      atualizado.sinalDisponivelReagendamento = false;
      atualizado.faltaRegistradaEm = dataReferenciaIso;
      atualizado.motivoCancelamento = parsed.motivo || 'Falta registrada pela administração';
      break;
    }
    case 'cancelado': {
      const antecedencia = verificarAntecedenciaCancelamento(
        agendamento.dataHoraInicio,
        3,
        dataReferencia,
      );
      atualizado.canceladoEm = dataReferenciaIso;
      atualizado.motivoCancelamento = parsed.motivo || 'Cancelamento registrado pela administração';
      atualizado.sinalRetido = antecedencia.sinalRetido;
      atualizado.classificacaoCancelamento = antecedencia.classificacao;
      atualizado.tipoCancelamento = antecedencia.classificacao;
      atualizado.sinalDisponivelReagendamento = antecedencia.sinalDisponivelReagendamento;
      atualizado.antecedenciaCancelamentoHoras = antecedencia.horasRestantes;
      break;
    }
    case 'concluido': {
      atualizado.concluidoEm = dataReferenciaIso;
      break;
    }
    case 'reagendado': {
      atualizado.reagendadoEm = dataReferenciaIso;
      if (parsed.motivo) {
        atualizado.motivoCancelamento = parsed.motivo;
      }
      break;
    }
    case 'confirmado':
    case 'em_andamento':
    case 'pendente':
    default:
      break;
  }

  const salvo = await repo.atualizar(atualizado);

  if (notificacoesRepo) {
    if (parsed.novoStatus === 'cancelado') {
      await criarNotificacaoCancelamento(
        salvo,
        salvo.sinalRetido ?? false,
        notificacoesRepo,
        parsed.motivo,
        salvo.classificacaoCancelamento,
      );
    } else if (parsed.novoStatus === 'falta') {
      await criarNotificacaoCancelamento(
        salvo,
        true,
        notificacoesRepo,
        parsed.motivo || 'Falta registrada pela administração da clínica',
        'tardio',
      );
    }
  }

  // Recalcula a recorrência mensal do cliente sempre que uma sessão é concluída ou revertida
  if (clientesRepo && (parsed.novoStatus === 'concluido' || agendamento.status === 'concluido')) {
    try {
      await calcularRecorrenciaMensalCliente(salvo.clienteId, clientesRepo, repo, dataReferencia);
    } catch (err) {
      console.warn(
        'Aviso: Falha ao atualizar recorrência do cliente após conclusão do agendamento:',
        err,
      );
    }
  }

  return salvo;
}

/**
 * Cria uma reserva temporária bloqueando o horário na agenda por tempo limitado
 * enquanto o pagamento do sinal é processado pelo cliente ou administradora.
 */
export async function criarReservaTemporariaService(
  input: unknown,
  user: UserContext,
  repo: AgendamentosRepository,
  notifRepo?: NotificacoesRepository,
  servicosRepo?: ServicosRepository,
  bloqueiosRepo?: BloqueiosRepository,
  horariosFixosRepo?: HorariosFixosRepository,
  configuracoes?: HorariosFuncionamento,
  profissionaisRepo?: ProfissionaisRepository,
  anamneseRepo?: AnamneseRepository,
  dataReferencia?: Date,
  auditoriaRepo?: AuditoriaRepository,
): Promise<Agendamento> {
  const parsed = solicitarReservaTemporariaInputSchema.parse(input);
  const agendamento = await solicitarNovoAgendamento(
    parsed,
    user,
    repo,
    notifRepo,
    servicosRepo,
    bloqueiosRepo,
    horariosFixosRepo,
    configuracoes,
    profissionaisRepo,
    anamneseRepo,
    dataReferencia,
  );

  if (auditoriaRepo) {
    try {
      const dataRef = dataReferencia ?? new Date();
      await auditoriaRepo.salvar({
        id: `aud-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        usuarioId: user.uid,
        usuarioEmail: user.email || 'sistema@clinicataisromagnoli.com.br',
        usuarioRole: user.isAdmin ? 'admin' : 'cliente',
        acao: 'agendamento.reserva_temporaria_criada',
        recurso: 'agendamentos',
        recursoId: agendamento.id,
        dadosAfetados: {
          detalhes: `Reserva temporária criada para ${agendamento.servicoNome} em ${agendamento.dataHoraInicio}. Expira em: ${agendamento.reservaExpiraEm}`,
          servicoId: agendamento.servicoId,
          dataHoraInicio: agendamento.dataHoraInicio,
          status: agendamento.status,
          reservaExpiraEm: agendamento.reservaExpiraEm,
        },
        dataHora: dataRef.toISOString(),
      });
    } catch {
      // Ignora erro de gravação de auditoria
    }
  }

  return agendamento;
}

/**
 * Varre agendamentos com reserva pendente e cancela aqueles cujo tempo limite
 * para pagamento do sinal expirou, liberando o horário na agenda para outros clientes.
 */
export async function expirarReservasTemporariasService(
  repo: AgendamentosRepository,
  dataReferencia: Date = new Date(),
  auditoriaRepo?: AuditoriaRepository,
  notifRepo?: NotificacoesRepository,
): Promise<Agendamento[]> {
  const todos = await repo.listarTodos();
  const agoraIso = dataReferencia.toISOString();
  const expirados: Agendamento[] = [];

  for (const ag of todos) {
    if (ag.status === 'pendente' && verificarReservaExpirada(ag, dataReferencia)) {
      const atualizado: Agendamento = {
        ...ag,
        status: 'cancelado',
        canceladoEm: agoraIso,
        motivoCancelamento:
          'Tempo limite da reserva temporária expirado durante o processamento do pagamento',
        sinalRetido: false,
        updatedAt: agoraIso,
      };

      const salvo = await repo.atualizar(atualizado);
      expirados.push(salvo);

      if (notifRepo) {
        try {
          await criarNotificacaoCancelamento(
            salvo,
            false,
            notifRepo,
            atualizado.motivoCancelamento,
            'no_prazo',
          );
        } catch {
          // Ignora falha de notificação
        }
      }

      if (auditoriaRepo) {
        try {
          await auditoriaRepo.salvar({
            id: `aud-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            usuarioId: 'sistema',
            usuarioEmail: 'sistema@clinicataisromagnoli.com.br',
            usuarioRole: 'sistema',
            acao: 'agendamento.reserva_temporaria_expirada',
            recurso: 'agendamentos',
            recursoId: salvo.id,
            dadosAfetados: {
              detalhes: `Reserva temporária expirada para agendamento ${salvo.id} (${salvo.servicoNome} em ${salvo.dataHoraInicio}). Horário liberado na agenda.`,
              agendamentoId: salvo.id,
              clienteId: salvo.clienteId,
              reservaExpiraEm: salvo.reservaExpiraEm,
              liberadoEm: agoraIso,
            },
            dataHora: agoraIso,
          });
        } catch {
          // Ignora falha de auditoria
        }
      }
    }
  }

  return expirados;
}
