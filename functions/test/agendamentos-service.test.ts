import { describe, it, expect, beforeEach } from 'vitest';
import {
  solicitarNovoAgendamento,
  criarReservaTemporariaService,
  expirarReservasTemporariasService,
  alterarAgendamentoExistente,
  cancelarAgendamentoExistente,
  atualizarStatusAgendamento,
  listarAgendamentos,
  AgendamentoBusinessError,
  type UserContext,
} from '../src/modules/agendamentos/agendamentos-service.js';
import { InMemoryAgendamentosRepository } from '../src/modules/agendamentos/agendamentos-repository.js';
import { InMemoryNotificacoesRepository } from '../src/modules/notificacoes/notificacoes-repository.js';
import { InMemoryBloqueiosRepository } from '../src/modules/agenda/bloqueios-repository.js';
import { InMemoryHorariosFixosRepository } from '../src/modules/agenda/horarios-fixos-repository.js';
import { InMemoryServicosRepository } from '../src/modules/servicos/servicos-repository.js';
import { InMemoryProfissionaisRepository } from '../src/modules/profissionais/profissionais-repository.js';
import { InMemoryAnamneseRepository } from '../src/modules/anamnese/anamnese-repository.js';
import { InMemoryClientesRepository } from '../src/modules/clientes/clientes-repository.js';
import { InMemoryAuditoriaRepository } from '../src/modules/auditoria/auditoria-repository.js';
import {
  salvarFichaAnamneseService,
  registrarLiberacaoMedicaService,
} from '../src/modules/anamnese/anamnese-service.js';
import {
  CONFIGURACAO_HORARIOS_PADRAO,
  ID_PROFISSIONAL_PADRAO,
  INITIAL_ANAMNESE_DATA,
  type ServicoModel,
} from '@clinica/shared';

const CONFIGURACAO_HORARIOS_TESTE = {
  ...CONFIGURACAO_HORARIOS_PADRAO,
  dias: CONFIGURACAO_HORARIOS_PADRAO.dias.map((dia) =>
    dia.dia === 4
      ? {
          ...dia,
          turnos: [
            { inicio: '08:00', fim: '13:00' },
            { inicio: '14:00', fim: '18:00' },
          ],
          intervalosManutencao: [],
        }
      : dia,
  ),
};

function solicitarAgendamentoComConfigTeste(
  ...args: Parameters<typeof solicitarNovoAgendamento>
): ReturnType<typeof solicitarNovoAgendamento> {
  const parametros = [...args];
  parametros[7] ??= CONFIGURACAO_HORARIOS_TESTE;
  return solicitarNovoAgendamento(...parametros);
}

function criarReservaComConfigTeste(
  ...args: Parameters<typeof criarReservaTemporariaService>
): ReturnType<typeof criarReservaTemporariaService> {
  const parametros = [...args];
  parametros[7] ??= CONFIGURACAO_HORARIOS_TESTE;
  return criarReservaTemporariaService(...parametros);
}

function alterarAgendamentoComConfigTeste(
  ...args: Parameters<typeof alterarAgendamentoExistente>
): ReturnType<typeof alterarAgendamentoExistente> {
  const parametros = [...args];
  parametros[7] ??= CONFIGURACAO_HORARIOS_TESTE;
  return alterarAgendamentoExistente(...parametros);
}

describe('Agendamentos Service (Functions Backend)', () => {
  let repo: InMemoryAgendamentosRepository;
  let notifRepo: InMemoryNotificacoesRepository;

  const clienteUser: UserContext = {
    uid: 'user-cliente-1',
    nome: 'Mariana Souza',
    email: 'mariana@exemplo.com',
    telefone: '(11) 98888-7777',
    isAdmin: false,
  };

  const adminUser: UserContext = {
    uid: 'admin-tais-1',
    nome: 'Tais Romagnoli',
    email: 'admin@clinicataisromagnoli.com.br',
    isAdmin: true,
  };

  beforeEach(() => {
    repo = new InMemoryAgendamentosRepository();
    notifRepo = new InMemoryNotificacoesRepository();
  });

  describe('solicitarNovoAgendamento', () => {
    it('cria agendamento com sucesso para cliente com sinal de 30% e status pendente', async () => {
      // Quinta-feira (22 de Outubro de 2026) - Dia ativo na clínica
      const input = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      const agendamento = await solicitarAgendamentoComConfigTeste(input, clienteUser, repo);

      expect(agendamento.id).toBeDefined();
      expect(agendamento.clienteId).toBe('user-cliente-1');
      expect(agendamento.clienteNome).toBe('Mariana Souza');
      expect(agendamento.valorTotalEmCentavos).toBe(17000);
      expect(agendamento.valorSinalEmCentavos).toBe(5100); // 30%
      expect(agendamento.saldoRestanteEmCentavos).toBe(11900); // 70%
      expect(agendamento.status).toBe('pendente');
      expect(agendamento.sinalIsento).toBe(false);
      expect(agendamento.origem).toBe('app_cliente');
      expect(agendamento.intervaloAposMinutos).toBe(30);
      expect(agendamento.dataHoraFim).toBe('2026-10-22T11:00:00.000Z');
    });

    it('vincula ao novo agendamento o crédito de sinal disponível do próprio cliente', async () => {
      const original = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );
      await repo.atualizar({
        ...original,
        status: 'cancelado',
        statusPagamento: 'pago',
        sinalPagoConfirmado: true,
        classificacaoCancelamento: 'no_prazo',
        sinalRetido: false,
        sinalDisponivelReagendamento: true,
        creditoRestanteEmCentavos: 5100,
      });

      const novo = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-29T10:00:00.000Z',
          metodoPagamento: 'pix' as const,
          creditoAgendamentoId: original.id,
        },
        clienteUser,
        repo,
      );

      expect(novo.creditoAgendamentoOrigemId).toBe(original.id);
      expect(novo.status).toBe('pendente');
    });

    it('não permite vincular crédito de sinal pertencente a outro cliente', async () => {
      const original = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );
      await repo.atualizar({
        ...original,
        clienteId: 'outro-cliente',
        status: 'cancelado',
        statusPagamento: 'pago',
        sinalPagoConfirmado: true,
        classificacaoCancelamento: 'no_prazo',
        sinalRetido: false,
        sinalDisponivelReagendamento: true,
        creditoRestanteEmCentavos: 5100,
      });

      await expect(
        solicitarAgendamentoComConfigTeste(
          {
            servicoId: 'massagem-relaxante',
            servicoNome: 'Massagem Relaxante',
            duracaoMinutos: 60,
            valorTotalEmCentavos: 17000,
            dataHoraInicio: '2026-10-29T10:00:00.000Z',
            metodoPagamento: 'pix' as const,
            creditoAgendamentoId: original.id,
          },
          clienteUser,
          repo,
        ),
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    it('não cria reserva usando crédito reservado para outra tentativa de pagamento', async () => {
      const original = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );
      await repo.atualizar({
        ...original,
        status: 'cancelado',
        statusPagamento: 'pago',
        sinalPagoConfirmado: true,
        classificacaoCancelamento: 'no_prazo',
        sinalRetido: false,
        sinalDisponivelReagendamento: true,
        creditoRestanteEmCentavos: 5100,
        creditoReservadoParaAgendamentoId: 'ag-outra-tentativa',
        creditoReservadoEmCentavos: 3000,
        creditoReservadoAte: new Date(Date.now() + 60_000).toISOString(),
      });

      await expect(
        solicitarAgendamentoComConfigTeste(
          {
            servicoId: 'massagem-relaxante',
            servicoNome: 'Massagem Relaxante',
            duracaoMinutos: 60,
            valorTotalEmCentavos: 17000,
            dataHoraInicio: '2026-10-29T10:00:00.000Z',
            metodoPagamento: 'pix' as const,
            creditoAgendamentoId: original.id,
          },
          clienteUser,
          repo,
        ),
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    it('confirma agendamento presencial administrativo sem exigir sinal ou flag de isenção', async () => {
      const input = {
        servicoId: 'drenagem-linfatica',
        servicoNome: 'Drenagem Linfática',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 18000,
        dataHoraInicio: '2026-10-22T14:00:00.000Z',
        metodoPagamento: 'presencial' as const,
      };

      const agendamento = await solicitarAgendamentoComConfigTeste(input, adminUser, repo);

      expect(agendamento.valorSinalEmCentavos).toBe(0);
      expect(agendamento.saldoRestanteEmCentavos).toBe(18000);
      expect(agendamento.sinalIsento).toBe(true);
      expect(agendamento.status).toBe('confirmado');
      expect(agendamento.origem).toBe('presencial_admin');
    });

    it('copia ID, nome, e-mail e telefone do perfil cadastrado ao criar agendamento para cliente', async () => {
      const clientesRepo = new InMemoryClientesRepository();
      await clientesRepo.salvar({
        uid: clienteUser.uid,
        nome: 'Nome oficial do perfil',
        email: 'perfil@example.com',
        telefone: '(11) 91234-5678',
        role: 'cliente',
        status: 'ativo',
        createdAt: '2026-10-01T10:00:00.000Z',
      });
      const input = {
        clienteId: clienteUser.uid,
        clienteNome: 'Nome alterado no navegador',
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      const agendamento = await solicitarAgendamentoComConfigTeste(
        input,
        adminUser,
        repo,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        clientesRepo,
      );

      expect(agendamento.clienteId).toBe(clienteUser.uid);
      expect(agendamento.clienteNome).toBe('Nome oficial do perfil');
      expect(agendamento.clienteEmail).toBe('perfil@example.com');
      expect(agendamento.clienteTelefone).toBe('(11) 91234-5678');
    });

    it('usa o UID autenticado e busca os dados do perfil sem recebê-los no pedido do cliente', async () => {
      const clientesRepo = new InMemoryClientesRepository();
      await clientesRepo.salvar({
        uid: clienteUser.uid,
        nome: 'Nome do cadastro',
        email: 'cadastro@example.com',
        telefone: '(21) 99876-5432',
        role: 'cliente',
        status: 'ativo',
        createdAt: '2026-10-01T10:00:00.000Z',
      });
      const input = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      const agendamento = await solicitarAgendamentoComConfigTeste(
        input,
        clienteUser,
        repo,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        clientesRepo,
      );

      expect(agendamento.clienteId).toBe(clienteUser.uid);
      expect(agendamento.clienteNome).toBe('Nome do cadastro');
      expect(agendamento.clienteEmail).toBe('cadastro@example.com');
      expect(agendamento.clienteTelefone).toBe('(21) 99876-5432');
    });

    it('não cria agendamento pelo backend quando o perfil do cliente não existe', async () => {
      const clientesRepo = new InMemoryClientesRepository();
      const input = {
        clienteId: 'cliente-sem-perfil',
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          input,
          adminUser,
          repo,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          clientesRepo,
        ),
      ).rejects.toThrow(/perfil do cliente não encontrado/i);
      expect(await repo.listarTodos()).toHaveLength(0);
    });

    it('rejeita agendamento em dia de folga da clínica (ex: Domingo ou Terça-feira)', async () => {
      // 2026-10-25 é Domingo (dia 0 = inativo)
      const inputDomingo = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-25T10:00:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      await expect(
        solicitarAgendamentoComConfigTeste(inputDomingo, clienteUser, repo),
      ).rejects.toThrow(/folga cadastrada/i);
    });

    it('rejeita agendamento quando há conflito de horário incluindo o intervalo de 30min', async () => {
      // Cria primeiro agendamento: 10:00 às 11:00 (com intervalo até 11:30)
      const input1 = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix' as const,
      };
      await solicitarAgendamentoComConfigTeste(input1, clienteUser, repo);

      // Tenta agendar às 11:15 (conflita com intervalo de 30 min pós-sessão)
      const input2 = {
        servicoId: 'massagem-terapeutica',
        servicoNome: 'Massagem Terapêutica',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 19000,
        dataHoraInicio: '2026-10-22T11:15:00.000Z',
        metodoPagamento: 'cartao' as const,
      };

      await expect(solicitarAgendamentoComConfigTeste(input2, clienteUser, repo)).rejects.toThrow(
        /não está disponível devido a outro agendamento ou intervalo de manutenção/i,
      );
    });

    it('permite novo agendamento após o término do anterior + 30 min de intervalo', async () => {
      // Primeiro agendamento: 10:00 às 11:00 (intervalo até 11:30)
      await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T10:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );

      // Segundo agendamento às 11:30 (exatamente após os 30 min de intervalo)
      const agendamento2 = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-terapeutica',
          servicoNome: 'Massagem Terapêutica',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 19000,
          dataHoraInicio: '2026-10-22T11:30:00.000Z',
          metodoPagamento: 'cartao' as const,
        },
        clienteUser,
        repo,
      );

      expect(agendamento2.id).toBeDefined();
    });

    it('rejeita agendamento quando a duração informada diverge da duração cadastrada no serviço', async () => {
      const servicosRepo = new InMemoryServicosRepository();
      const servicoMock: ServicoModel = {
        id: 'serv-relaxante-60',
        nome: 'Massagem Relaxante',
        descricao: 'Massagem relaxante corporal',
        duracaoMinutos: 60,
        preco: 170,
        sinal: 51,
        ativo: true,
        categoria: 'Relaxamento',
        destaque: true,
        ordemExibicao: 1,
        slug: 'massagem-relaxante',
        sinalPersonalizado: false,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T00:00:00.000Z',
      };
      await servicosRepo.salvar(servicoMock);

      // Tenta solicitar informando 45 minutos ao invés de 60
      const input = {
        servicoId: 'serv-relaxante-60',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 45,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      await expect(
        solicitarAgendamentoComConfigTeste(input, clienteUser, repo, notifRepo, servicosRepo),
      ).rejects.toThrow(/não corresponde à duração cadastrada para o serviço/i);
    });

    it('rejeita agendamento fora dos turnos de funcionamento quando a configuração da clínica é validada', async () => {
      // Início às 17:30 com 60 min ultrapassa o término do turno às 18:00
      const input = {
        servicoId: 'serv-qualquer',
        servicoNome: 'Massagem',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 15000,
        dataHoraInicio: '2026-10-22T17:30:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          input,
          clienteUser,
          repo,
          notifRepo,
          undefined,
          undefined,
          undefined,
          CONFIGURACAO_HORARIOS_PADRAO,
        ),
      ).rejects.toThrow(/ultrapassa os turnos de atendimento da clínica/i);
    });

    it('rejeita agendamento durante intervalo de manutenção (almoço/higienização)', async () => {
      // Intervalo de manutenção de 12:00 às 14:00
      const input = {
        servicoId: 'serv-qualquer',
        servicoNome: 'Massagem',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 15000,
        dataHoraInicio: '2026-10-22T12:30:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          input,
          clienteUser,
          repo,
          notifRepo,
          undefined,
          undefined,
          undefined,
          CONFIGURACAO_HORARIOS_PADRAO,
        ),
      ).rejects.toThrow(/ultrapassa os turnos de atendimento/i);
    });

    it('rejeita agendamento para data ou horário no passado (HTTP 422)', async () => {
      const dataRef = new Date('2026-10-23T10:00:00.000Z');
      const input = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 12000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z', // 1 dia antes da dataRef
        metodoPagamento: 'pix' as const,
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          input,
          clienteUser,
          repo,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          dataRef,
        ),
      ).rejects.toMatchObject({
        statusCode: 422,
        message: expect.stringMatching(/já passou/i),
      });
    });
  });

  describe('cancelarAgendamentoExistente', () => {
    it('cancela agendamento com mais de 3 horas de antecedência, liberando o sinal e classificando como no_prazo', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );
      await repo.atualizar({ ...agendamento, statusPagamento: 'pago' });

      // Cancelamento às 09:00 (5 horas antes do horário das 14:00)
      const dataReferencia = new Date('2026-10-22T09:00:00.000Z');

      const cancelado = await cancelarAgendamentoExistente(
        { agendamentoId: agendamento.id, motivo: 'Imprevisto' },
        clienteUser,
        repo,
        dataReferencia,
      );

      expect(cancelado.status).toBe('cancelado');
      expect(cancelado.classificacaoCancelamento).toBe('no_prazo');
      expect(cancelado.tipoCancelamento).toBe('no_prazo');
      expect(cancelado.sinalRetido).toBe(false);
      expect(cancelado.sinalDisponivelReagendamento).toBe(true);
      expect(cancelado.antecedenciaCancelamentoHoras).toBe(5);
      expect(cancelado.motivoCancelamento).toBe('Imprevisto');
    });

    it('cancela agendamento com menos de 3 horas de antecedência, retendo o sinal e classificando como tardio', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );
      await repo.atualizar({ ...agendamento, statusPagamento: 'pago' });

      // Cancelamento às 12:30 (1h30 antes do horário das 14:00)
      const dataReferencia = new Date('2026-10-22T12:30:00.000Z');

      const cancelado = await cancelarAgendamentoExistente(
        { agendamentoId: agendamento.id, motivo: 'Cancelamento tardio' },
        clienteUser,
        repo,
        dataReferencia,
      );

      expect(cancelado.status).toBe('cancelado');
      expect(cancelado.classificacaoCancelamento).toBe('tardio');
      expect(cancelado.tipoCancelamento).toBe('tardio');
      expect(cancelado.sinalRetido).toBe(true); // Retém sinal conforme regra de produto
      expect(cancelado.sinalDisponivelReagendamento).toBe(false);
      expect(cancelado.antecedenciaCancelamentoHoras).toBe(1);
    });

    it('cancela agendamento no limite exato de 3 horas classificando como no_prazo', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );
      await repo.atualizar({ ...agendamento, statusPagamento: 'pago' });

      // Cancelamento às 11:00 (exatamente 3 horas antes)
      const dataReferencia = new Date('2026-10-22T11:00:00.000Z');

      const cancelado = await cancelarAgendamentoExistente(
        { agendamentoId: agendamento.id, motivo: 'No limite' },
        clienteUser,
        repo,
        dataReferencia,
      );

      expect(cancelado.status).toBe('cancelado');
      expect(cancelado.classificacaoCancelamento).toBe('no_prazo');
      expect(cancelado.sinalRetido).toBe(false);
      expect(cancelado.sinalDisponivelReagendamento).toBe(true);
    });

    it('impede cancelamento de agendamento já concluído ou já cancelado', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );

      // Primeiro cancelamento com sucesso
      await cancelarAgendamentoExistente({ agendamentoId: agendamento.id }, clienteUser, repo);

      // Tentativa de segundo cancelamento
      await expect(
        cancelarAgendamentoExistente({ agendamentoId: agendamento.id }, clienteUser, repo),
      ).rejects.toMatchObject({
        statusCode: 400,
        message: 'Este agendamento já se encontra cancelado.',
      });
    });

    it('impede que outro cliente cancele agendamento alheio', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );

      const outroCliente: UserContext = {
        uid: 'user-hacker-2',
        nome: 'Outro Usuário',
        isAdmin: false,
      };

      await expect(
        cancelarAgendamentoExistente({ agendamentoId: agendamento.id }, outroCliente, repo),
      ).rejects.toThrow(AgendamentoBusinessError);
    });
  });

  describe('listarAgendamentos', () => {
    it('retorna apenas os agendamentos do cliente solicitante', async () => {
      await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T10:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );

      const lista = await listarAgendamentos(clienteUser, undefined, repo);
      expect(lista).toHaveLength(1);
      expect(lista[0]?.clienteId).toBe('user-cliente-1');
    });
  });

  describe('Integração com Notificações Internas', () => {
    it('gera notificação interna de confirmação ao solicitar novo agendamento', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T10:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
        notifRepo,
      );

      const notifs = await notifRepo.listarPorDestinatario(clienteUser.uid);
      expect(notifs).toHaveLength(1);
      expect(notifs[0].evento).toBe('confirmacao');
      expect(notifs[0].agendamentoId).toBe(agendamento.id);
      expect(notifs[0].titulo).toContain('Sessão Confirmada');
    });

    it('gera notificação interna de cancelamento ao cancelar agendamento', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );

      // Cancelamento com 4h de antecedência
      const dataRef = new Date('2026-10-22T10:00:00.000Z');
      await cancelarAgendamentoExistente(
        { agendamentoId: agendamento.id, motivo: 'Imprevisto pessoal' },
        clienteUser,
        repo,
        notifRepo,
        dataRef,
      );

      const notifs = await notifRepo.listarPorDestinatario(clienteUser.uid);
      expect(notifs).toHaveLength(1);
      expect(notifs[0].evento).toBe('cancelamento');
      expect(notifs[0].mensagem).toContain('crédito para reagendamento futuro');
      expect(notifs[0].mensagem).toContain(
        'Você pode usar o valor do sinal em um novo agendamento.',
      );
      expect(notifs[0].metadados?.classificacaoCancelamento).toBe('no_prazo');
      expect(notifs[0].metadados?.sinalDisponivelReagendamento).toBe(true);
      expect(notifs[0].metadados?.sinalRetido).toBe(false);
    });

    it('gera notificação interna de cancelamento tardio com metadados e mensagem do Brandbook', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );
      await repo.atualizar({ ...agendamento, statusPagamento: 'pago' });

      // Cancelamento com apenas 1 hora de antecedência (tardio)
      const dataRef = new Date('2026-10-22T13:00:00.000Z');
      await cancelarAgendamentoExistente(
        { agendamentoId: agendamento.id, motivo: 'Imprevisto de última hora' },
        clienteUser,
        repo,
        notifRepo,
        dataRef,
      );

      const notifs = await notifRepo.listarPorDestinatario(clienteUser.uid);
      expect(notifs).toHaveLength(1);
      expect(notifs[0].evento).toBe('cancelamento');
      expect(notifs[0].mensagem).toContain('classificado como tardio');
      expect(notifs[0].mensagem).toContain('o valor do sinal não poderá ser reutilizado');
      expect(notifs[0].metadados?.classificacaoCancelamento).toBe('tardio');
      expect(notifs[0].metadados?.sinalRetido).toBe(true);
      expect(notifs[0].metadados?.sinalDisponivelReagendamento).toBe(false);
    });
  });

  describe('alterarAgendamentoExistente', () => {
    it('mantém o sinal já pago e a cobrança associados ao mesmo agendamento', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'shiatsu',
          servicoNome: 'Shiatsu Express',
          duracaoMinutos: 45,
          valorTotalEmCentavos: 15000,
          dataHoraInicio: '2026-10-22T09:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );
      const pagamentoConfirmado = {
        ...agendamento,
        status: 'confirmado' as const,
        statusPagamento: 'pago' as const,
        valorSinalPagoEmCentavos: 4500,
        sinalPagoConfirmado: true,
        cobrancaSinalId: 'mp-payment-123',
      };
      await repo.atualizar(pagamentoConfirmado);

      const alterado = await alterarAgendamentoComConfigTeste(
        {
          agendamentoId: agendamento.id,
          novaDataHoraInicio: '2026-10-22T15:00:00.000Z',
        },
        clienteUser,
        repo,
        notifRepo,
        new Date('2026-10-21T09:00:00.000Z'),
      );

      expect(alterado.id).toBe(agendamento.id);
      expect(alterado.dataHoraInicio).toBe('2026-10-22T15:00:00.000Z');
      expect(alterado.statusPagamento).toBe('pago');
      expect(alterado.valorSinalPagoEmCentavos).toBe(4500);
      expect(alterado.sinalPagoConfirmado).toBe(true);
      expect(alterado.cobrancaSinalId).toBe('mp-payment-123');
    });

    it('altera data/horário do agendamento com sucesso e dispara notificação de alteração', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'shiatsu',
          servicoNome: 'Shiatsu Express',
          duracaoMinutos: 45,
          valorTotalEmCentavos: 15000,
          dataHoraInicio: '2026-10-22T09:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );

      // Reagenda 24h antes do horário original
      const dataRef = new Date('2026-10-21T09:00:00.000Z');
      const alterado = await alterarAgendamentoComConfigTeste(
        {
          agendamentoId: agendamento.id,
          novaDataHoraInicio: '2026-10-22T15:00:00.000Z',
          motivo: 'Ajuste de agenda de trabalho',
        },
        clienteUser,
        repo,
        notifRepo,
        dataRef,
      );

      expect(alterado.dataHoraInicio).toBe('2026-10-22T15:00:00.000Z');
      expect(alterado.dataHoraFim).toBe('2026-10-22T15:45:00.000Z');

      const notifs = await notifRepo.listarPorDestinatario(clienteUser.uid);
      expect(notifs).toHaveLength(1);
      expect(notifs[0].evento).toBe('alteracao');
      expect(notifs[0].titulo).toContain('Agendamento Alterado');
      expect(notifs[0].mensagem).toContain('anteriormente em');
    });

    it('recusa novo horário em dia fechado pela configuração da clínica', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'shiatsu',
          servicoNome: 'Shiatsu Express',
          duracaoMinutos: 45,
          valorTotalEmCentavos: 15000,
          dataHoraInicio: '2026-10-22T09:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );
      const configuracao = structuredClone(CONFIGURACAO_HORARIOS_PADRAO);
      configuracao.dias = configuracao.dias.map((dia) => ({
        ...dia,
        ativo: dia.dia === 4,
        turnos: dia.dia === 4 ? [{ inicio: '08:00', fim: '18:00' }] : [],
        intervalosManutencao: [],
      }));

      await expect(
        alterarAgendamentoComConfigTeste(
          {
            agendamentoId: agendamento.id,
            novaDataHoraInicio: '2026-10-23T14:00:00.000Z',
          },
          clienteUser,
          repo,
          undefined,
          new Date('2026-10-20T10:00:00.000Z'),
          undefined,
          undefined,
          configuracao,
        ),
      ).rejects.toThrow(/não realiza atendimentos no dia da semana/i);
    });

    it('bloqueia tentativa de alteração com menos de 3 horas de antecedência pelo cliente', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'shiatsu',
          servicoNome: 'Shiatsu Express',
          duracaoMinutos: 45,
          valorTotalEmCentavos: 15000,
          dataHoraInicio: '2026-10-22T09:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );

      // Tentativa 1 hora antes do agendamento
      const dataRef = new Date('2026-10-22T08:00:00.000Z');

      await expect(
        alterarAgendamentoComConfigTeste(
          {
            agendamentoId: agendamento.id,
            novaDataHoraInicio: '2026-10-22T15:00:00.000Z',
          },
          clienteUser,
          repo,
          notifRepo,
          dataRef,
        ),
      ).rejects.toThrow(
        'Reagendamentos devem ser solicitados com pelo menos 3 horas de antecedência',
      );
    });

    it('permite que a administradora altere o agendamento mesmo com menos de 3 horas', async () => {
      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'shiatsu',
          servicoNome: 'Shiatsu Express',
          duracaoMinutos: 45,
          valorTotalEmCentavos: 15000,
          dataHoraInicio: '2026-10-22T09:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );

      const dataRef = new Date('2026-10-22T08:30:00.000Z'); // 30 minutos antes
      const alterado = await alterarAgendamentoComConfigTeste(
        {
          agendamentoId: agendamento.id,
          novaDataHoraInicio: '2026-10-22T16:00:00.000Z',
        },
        adminUser,
        repo,
        notifRepo,
        dataRef,
      );

      expect(alterado.dataHoraInicio).toBe('2026-10-22T16:00:00.000Z');
    });

    it('impede alteração para horário conflitante com outro agendamento existente', async () => {
      // Agendamento 1: 10:00 às 11:00 (mais intervalo até 11:30)
      await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'drenagem',
          servicoNome: 'Drenagem',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 18000,
          dataHoraInicio: '2026-10-22T10:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );

      // Agendamento 2: 14:00 às 15:00
      const agendamento2 = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'shiatsu',
          servicoNome: 'Shiatsu',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 16000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
      );

      // Tenta reagendar Agendamento 2 para 10:45 (colidindo com o Agendamento 1 + intervalo)
      const dataRef = new Date('2026-10-21T10:00:00.000Z');
      await expect(
        alterarAgendamentoComConfigTeste(
          {
            agendamentoId: agendamento2.id,
            novaDataHoraInicio: '2026-10-22T10:45:00.000Z',
          },
          clienteUser,
          repo,
          notifRepo,
          dataRef,
        ),
      ).rejects.toThrow(AgendamentoBusinessError);
    });

    it('rejeita reagendamento para data ou horário no passado (HTTP 422)', async () => {
      const agendamento = await repo.salvar({
        id: 'ag-reagendar-passado',
        clienteId: clienteUser.uid,
        clienteNome: 'Mariana',
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 12000,
        valorSinalEmCentavos: 3600,
        saldoRestanteEmCentavos: 8400,
        dataHoraInicio: '2026-10-25T10:00:00.000Z',
        dataHoraFim: '2026-10-25T11:00:00.000Z',
        status: 'pendente',
        metodoPagamento: 'pix',
        profissionalId: 'prof-tais-romagnoli',
        createdAt: '2026-10-20T08:00:00.000Z',
        updatedAt: '2026-10-20T08:00:00.000Z',
      });

      const dataRef = new Date('2026-10-24T12:00:00.000Z');
      await expect(
        alterarAgendamentoComConfigTeste(
          {
            agendamentoId: agendamento.id,
            novaDataHoraInicio: '2026-10-23T15:00:00.000Z',
          },
          clienteUser,
          repo,
          undefined,
          dataRef,
        ),
      ).rejects.toMatchObject({
        statusCode: 422,
        message: expect.stringMatching(/já passou/i),
      });
    });

    it('impede solicitação de agendamento que colide com bloqueio único ativo na agenda', async () => {
      const bloqueiosRepo = new InMemoryBloqueiosRepository();
      const horariosFixosRepo = new InMemoryHorariosFixosRepository();

      await bloqueiosRepo.salvar({
        id: 'bl-1',
        tipo: 'unico',
        data: '2026-10-22',
        horaInicio: '14:00',
        horaFim: '16:00',
        diaInteiro: false,
        motivo: 'Manutenção da sala de massoterapia',
        profissionalId: 'default',
        ativo: true,
        criadoPor: 'admin-1',
        criadoEm: '2026-10-01T00:00:00.000Z',
      });

      const input = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T14:30:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          input,
          clienteUser,
          repo,
          notifRepo,
          undefined,
          bloqueiosRepo,
          horariosFixosRepo,
        ),
      ).rejects.toThrow(/bloqueio pontual/);
    });

    it('impede agendamento que colide com horário fixo reservado para outro cliente', async () => {
      const bloqueiosRepo = new InMemoryBloqueiosRepository();
      const horariosFixosRepo = new InMemoryHorariosFixosRepository();

      // 2026-10-22 é quinta-feira (dia 4)
      await horariosFixosRepo.salvar({
        id: 'fixo-1',
        clienteId: 'outro-cliente-titular',
        clienteNome: 'Beatriz Silva',
        diaSemana: 4,
        horaInicio: '10:00',
        horaFim: '11:00',
        frequencia: 'semanal',
        dataInicio: '2026-10-01',
        profissionalId: 'default',
        ativo: true,
        criadoPor: 'admin-1',
        criadoEm: '2026-10-01T00:00:00.000Z',
      });

      const input = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          input,
          clienteUser,
          repo,
          notifRepo,
          undefined,
          bloqueiosRepo,
          horariosFixosRepo,
        ),
      ).rejects.toThrow(/cliente fixo/);
    });

    it('permite agendamento quando o solicitante for o próprio titular do horário fixo', async () => {
      const bloqueiosRepo = new InMemoryBloqueiosRepository();
      const horariosFixosRepo = new InMemoryHorariosFixosRepository();

      await horariosFixosRepo.salvar({
        id: 'fixo-2',
        clienteId: 'user-cliente-1', // Mesmo uid do clienteUser
        clienteNome: 'Mariana Souza',
        diaSemana: 4,
        horaInicio: '10:00',
        horaFim: '11:00',
        frequencia: 'semanal',
        dataInicio: '2026-10-01',
        profissionalId: 'default',
        ativo: true,
        criadoPor: 'admin-1',
        criadoEm: '2026-10-01T00:00:00.000Z',
      });

      const input = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix' as const,
      };

      const ag = await solicitarAgendamentoComConfigTeste(
        input,
        clienteUser,
        repo,
        notifRepo,
        undefined,
        bloqueiosRepo,
        horariosFixosRepo,
      );

      expect(ag.id).toBeDefined();
      expect(ag.status).toBe('pendente');
    });
  });

  describe('Validações de Vínculo com Profissionais', () => {
    let profissionaisRepo: InMemoryProfissionaisRepository;
    let servicosRepo: InMemoryServicosRepository;

    const servicoMassagem: ServicoModel = {
      id: 'massagem-relaxante',
      nome: 'Massagem Relaxante',
      duracaoMinutos: 60,
      preco: 170,
      precoEmCentavos: 17000,
      sinal: 51,
      sinalEmCentavos: 5100,
      sinalPercentual: 30,
      descricao: 'Relaxamento muscular',
      ativo: true,
      profissionaisHabilitados: [ID_PROFISSIONAL_PADRAO],
      profissionalPadraoId: ID_PROFISSIONAL_PADRAO,
    };

    beforeEach(async () => {
      profissionaisRepo = new InMemoryProfissionaisRepository();
      await profissionaisRepo.salvar({
        id: ID_PROFISSIONAL_PADRAO,
        nome: 'Tais Romagnoli',
        especialidade: 'Massoterapeuta',
        ativo: true,
        diasFolga: [0, 2],
        intervaloMinutos: 30,
        createdAt: '2026-10-01T00:00:00.000Z',
      });
      servicosRepo = new InMemoryServicosRepository();
      await servicosRepo.salvar(servicoMassagem);
    });

    it('vincula com sucesso o agendamento ao profissional cadastrado e preenche o nome oficial', async () => {
      const input = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-21T14:00:00.000Z', // Quarta-feira
        metodoPagamento: 'pix' as const,
        profissionalId: ID_PROFISSIONAL_PADRAO,
        profissionalNome: 'Nome Qualquer Submetido',
      };

      const ag = await solicitarAgendamentoComConfigTeste(
        input,
        clienteUser,
        repo,
        notifRepo,
        servicosRepo,
        undefined,
        undefined,
        undefined,
        profissionaisRepo,
      );

      expect(ag.profissionalId).toBe(ID_PROFISSIONAL_PADRAO);
      expect(ag.profissionalNome).toBe('Tais Romagnoli'); // Nome oficial do cadastro
    });

    it('permite serviço sem liberação médica quando a ficha completa tem uma condição clínica', async () => {
      const anamneseRepo = new InMemoryAnamneseRepository();
      await anamneseRepo.salvar(clienteUser.uid, {
        ...INITIAL_ANAMNESE_DATA,
        consentimentoConfirmado: true,
        tratamentoOncologico: { resposta: true, detalhes: 'Em acompanhamento médico' },
        clienteId: clienteUser.uid,
        submittedAt: '2026-10-10T10:00:00.000Z',
        updatedAt: '2026-10-10T10:00:00.000Z',
        pontosAtencao: ['Tratamento Oncológico: Em acompanhamento médico'],
        exigeLiberacaoMedica: true,
        contraindicacoes: ['Tratamento Oncológico: Em acompanhamento médico'],
        liberacaoMedicaAprovada: false,
      });

      const agendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-21T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
          profissionalId: ID_PROFISSIONAL_PADRAO,
        },
        clienteUser,
        repo,
        notifRepo,
        servicosRepo,
        undefined,
        undefined,
        undefined,
        profissionaisRepo,
        anamneseRepo,
      );

      expect(agendamento.status).toBe('pendente');
      expect(agendamento.clienteId).toBe(clienteUser.uid);
    });

    it('rejeita agendamento se o profissional selecionado não existir (404)', async () => {
      const input = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-21T14:00:00.000Z',
        metodoPagamento: 'pix' as const,
        profissionalId: 'prof-inexistente',
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          input,
          clienteUser,
          repo,
          notifRepo,
          servicosRepo,
          undefined,
          undefined,
          undefined,
          profissionaisRepo,
        ),
      ).rejects.toThrow('Profissional selecionado não encontrado.');
    });

    it('rejeita agendamento se o profissional estiver inativo (422)', async () => {
      await profissionaisRepo.salvar({
        id: 'prof-inativo',
        nome: 'Profissional Inativo',
        especialidade: 'Massoterapeuta',
        ativo: false,
        diasFolga: [0],
        intervaloMinutos: 30,
        createdAt: new Date().toISOString(),
      });

      const input = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-21T14:00:00.000Z',
        metodoPagamento: 'pix' as const,
        profissionalId: 'prof-inativo',
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          input,
          clienteUser,
          repo,
          notifRepo,
          servicosRepo,
          undefined,
          undefined,
          undefined,
          profissionaisRepo,
        ),
      ).rejects.toThrow('O profissional selecionado não está ativo para agendamentos.');
    });

    it('rejeita agendamento se for em dia de folga cadastrado para o profissional (422)', async () => {
      // Tais Romagnoli folga domingo (0) e terça (2)
      // 2026-10-20 foi uma terça-feira
      const inputTerca = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-20T14:00:00.000Z',
        metodoPagamento: 'pix' as const,
        profissionalId: ID_PROFISSIONAL_PADRAO,
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          inputTerca,
          clienteUser,
          repo,
          notifRepo,
          servicosRepo,
          undefined,
          undefined,
          undefined,
          profissionaisRepo,
        ),
      ).rejects.toThrow('folga cadastrada');
    });

    it('rejeita agendamento se o profissional selecionado não realizar o procedimento solicitado (422)', async () => {
      await profissionaisRepo.salvar({
        id: 'prof-acupuntura',
        nome: 'Mariana Acupunturista',
        especialidade: 'Acupuntura',
        ativo: true,
        diasFolga: [0],
        intervaloMinutos: 30,
        createdAt: new Date().toISOString(),
      });

      const input = {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-21T14:00:00.000Z',
        metodoPagamento: 'pix' as const,
        profissionalId: 'prof-acupuntura', // Não está em profissionaisHabilitados do serviço
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          input,
          clienteUser,
          repo,
          notifRepo,
          servicosRepo,
          undefined,
          undefined,
          undefined,
          profissionaisRepo,
        ),
      ).rejects.toThrow('O profissional selecionado não realiza o procedimento solicitado.');
    });

    it('valida o novo profissional ao alterar/reagendar um agendamento', async () => {
      await profissionaisRepo.salvar({
        id: 'prof-camila',
        nome: 'Camila Massagens',
        especialidade: 'Massoterapeuta',
        ativo: true,
        diasFolga: [0],
        intervaloMinutos: 30,
        createdAt: new Date().toISOString(),
      });

      await servicosRepo.salvar({
        ...servicoMassagem,
        profissionaisHabilitados: [ID_PROFISSIONAL_PADRAO, 'prof-camila'],
      });

      // Cria agendamento inicial com Tais
      const agOriginal = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-21T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
          profissionalId: ID_PROFISSIONAL_PADRAO,
        },
        clienteUser,
        repo,
        notifRepo,
        servicosRepo,
        undefined,
        undefined,
        undefined,
        profissionaisRepo,
      );

      // Reagenda para quinta-feira trocando profissional para Camila
      const reagendado = await alterarAgendamentoComConfigTeste(
        {
          agendamentoId: agOriginal.id,
          novaDataHoraInicio: '2026-10-22T15:00:00.000Z',
          novoProfissionalId: 'prof-camila',
        },
        clienteUser,
        repo,
        notifRepo,
        new Date('2026-10-20T10:00:00.000Z'),
        undefined,
        undefined,
        undefined,
        profissionaisRepo,
        servicosRepo,
      );

      expect(reagendado.profissionalId).toBe('prof-camila');
      expect(reagendado.profissionalNome).toBe('Camila Massagens');
    });
  });

  describe('atualizarStatusAgendamento', () => {
    it('bloqueia usuário cliente comum de alterar status de agendamento (HTTP 403)', async () => {
      await expect(
        atualizarStatusAgendamento(
          { agendamentoId: 'ag-1', novoStatus: 'concluido' },
          clienteUser,
          repo,
        ),
      ).rejects.toThrow('Acesso negado');
    });

    it('lança 404 se o agendamento não for encontrado', async () => {
      await expect(
        atualizarStatusAgendamento(
          { agendamentoId: 'inexistente', novoStatus: 'confirmado' },
          adminUser,
          repo,
        ),
      ).rejects.toThrow('Agendamento não encontrado');
    });

    it('permite que a administradora confirme um agendamento pendente', async () => {
      const agOriginal = await repo.salvar({
        id: 'ag-pendente',
        clienteId: clienteUser.uid,
        clienteNome: clienteUser.nome,
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        valorSinalEmCentavos: 5100,
        saldoRestanteEmCentavos: 11900,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        dataHoraFim: '2026-10-22T11:00:00.000Z',
        intervaloAposMinutos: 30,
        profissionalId: ID_PROFISSIONAL_PADRAO,
        profissionalNome: 'Tais Romagnoli',
        status: 'pendente',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: '2026-10-20T10:00:00.000Z',
        updatedAt: '2026-10-20T10:00:00.000Z',
      });

      const atualizado = await atualizarStatusAgendamento(
        { agendamentoId: agOriginal.id, novoStatus: 'confirmado' },
        adminUser,
        repo,
      );

      expect(atualizado.status).toBe('confirmado');
    });

    it('permite transicionar de confirmado para em_andamento e depois concluido', async () => {
      const agOriginal = await repo.salvar({
        id: 'ag-fluxo-conclusao',
        clienteId: clienteUser.uid,
        clienteNome: clienteUser.nome,
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        valorSinalEmCentavos: 5100,
        saldoRestanteEmCentavos: 11900,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        dataHoraFim: '2026-10-22T11:00:00.000Z',
        intervaloAposMinutos: 30,
        profissionalId: ID_PROFISSIONAL_PADRAO,
        profissionalNome: 'Tais Romagnoli',
        status: 'confirmado',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: '2026-10-20T10:00:00.000Z',
        updatedAt: '2026-10-20T10:00:00.000Z',
      });

      // 1. Inicia o atendimento
      const emAndamento = await atualizarStatusAgendamento(
        { agendamentoId: agOriginal.id, novoStatus: 'em_andamento' },
        adminUser,
        repo,
      );
      expect(emAndamento.status).toBe('em_andamento');

      // 2. Conclui o atendimento
      const concluido = await atualizarStatusAgendamento(
        { agendamentoId: agOriginal.id, novoStatus: 'concluido' },
        adminUser,
        repo,
      );
      expect(concluido.status).toBe('concluido');
      expect(concluido.concluidoEm).toBeDefined();
    });

    it('atualiza a recorrência mensal do cliente para true ao concluir a 2ª sessão no mês', async () => {
      const clientesRepo = new InMemoryClientesRepository();
      await clientesRepo.salvar({
        uid: clienteUser.uid,
        nome: clienteUser.nome,
        email: clienteUser.email,
        telefone: '(11) 98765-4321',
        role: 'cliente',
        status: 'ativo',
        createdAt: '2026-10-01T10:00:00.000Z',
      });

      // 1ª sessão concluída no mesmo mês
      await repo.salvar({
        id: 'ag-concluido-1',
        clienteId: clienteUser.uid,
        clienteNome: clienteUser.nome,
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        valorSinalEmCentavos: 5100,
        saldoRestanteEmCentavos: 11900,
        dataHoraInicio: '2026-10-05T10:00:00.000Z',
        dataHoraFim: '2026-10-05T11:00:00.000Z',
        intervaloAposMinutos: 30,
        profissionalId: ID_PROFISSIONAL_PADRAO,
        profissionalNome: 'Tais Romagnoli',
        status: 'concluido',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        concluidoEm: '2026-10-05T11:00:00.000Z',
        createdAt: '2026-10-01T10:00:00.000Z',
        updatedAt: '2026-10-05T11:00:00.000Z',
      });

      // 2ª sessão que será concluída agora
      const ag2 = await repo.salvar({
        id: 'ag-concluido-2',
        clienteId: clienteUser.uid,
        clienteNome: clienteUser.nome,
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        valorSinalEmCentavos: 5100,
        saldoRestanteEmCentavos: 11900,
        dataHoraInicio: '2026-10-20T10:00:00.000Z',
        dataHoraFim: '2026-10-20T11:00:00.000Z',
        intervaloAposMinutos: 30,
        profissionalId: ID_PROFISSIONAL_PADRAO,
        profissionalNome: 'Tais Romagnoli',
        status: 'em_andamento',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: '2026-10-01T10:00:00.000Z',
        updatedAt: '2026-10-20T10:00:00.000Z',
      });

      const resultado = await atualizarStatusAgendamento(
        { agendamentoId: ag2.id, novoStatus: 'concluido' },
        adminUser,
        repo,
        notifRepo,
        new Date('2026-10-20T11:00:00.000Z'),
        undefined,
        clientesRepo,
      );

      expect(resultado.status).toBe('concluido');

      const clienteAtualizado = await clientesRepo.buscarPorUid(clienteUser.uid);
      expect(clienteAtualizado?.recorrente).toBe(true);
      expect(clienteAtualizado?.totalAtendimentosMes).toBe(2);
      expect(clienteAtualizado?.mesReferenciaRecorrencia).toBe('2026-10');
    });

    it('registra falta com retenção total do sinal e criação de notificação', async () => {
      const agOriginal = await repo.salvar({
        id: 'ag-falta',
        clienteId: clienteUser.uid,
        clienteNome: clienteUser.nome,
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        valorSinalEmCentavos: 5100,
        saldoRestanteEmCentavos: 11900,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        dataHoraFim: '2026-10-22T11:00:00.000Z',
        intervaloAposMinutos: 30,
        profissionalId: ID_PROFISSIONAL_PADRAO,
        profissionalNome: 'Tais Romagnoli',
        status: 'confirmado',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: '2026-10-20T10:00:00.000Z',
        updatedAt: '2026-10-20T10:00:00.000Z',
      });

      const atualizado = await atualizarStatusAgendamento(
        {
          agendamentoId: agOriginal.id,
          novoStatus: 'falta',
          motivo: 'Cliente não compareceu e não atendeu telefone',
        },
        adminUser,
        repo,
        notifRepo,
      );

      expect(atualizado.status).toBe('falta');
      expect(atualizado.sinalRetido).toBe(true);
      expect(atualizado.sinalDisponivelReagendamento).toBe(false);
      expect(atualizado.faltaRegistradaEm).toBeDefined();

      const notifs = await notifRepo.listarPorDestinatario(clienteUser.uid);
      expect(notifs.length).toBeGreaterThan(0);
    });

    it('registra status reagendado marcando reagendadoEm', async () => {
      const agOriginal = await repo.salvar({
        id: 'ag-reagendado',
        clienteId: clienteUser.uid,
        clienteNome: clienteUser.nome,
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        valorSinalEmCentavos: 5100,
        saldoRestanteEmCentavos: 11900,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        dataHoraFim: '2026-10-22T11:00:00.000Z',
        intervaloAposMinutos: 30,
        profissionalId: ID_PROFISSIONAL_PADRAO,
        profissionalNome: 'Tais Romagnoli',
        status: 'confirmado',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: '2026-10-20T10:00:00.000Z',
        updatedAt: '2026-10-20T10:00:00.000Z',
      });

      const atualizado = await atualizarStatusAgendamento(
        {
          agendamentoId: agOriginal.id,
          novoStatus: 'reagendado',
          motivo: 'Remarcado para a próxima semana',
        },
        adminUser,
        repo,
      );

      expect(atualizado.status).toBe('reagendado');
      expect(atualizado.reagendadoEm).toBeDefined();
    });

    it('rejeita transição a partir de estados terminais (ex: concluido para pendente)', async () => {
      const agConcluido = await repo.salvar({
        id: 'ag-terminal',
        clienteId: clienteUser.uid,
        clienteNome: clienteUser.nome,
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        valorSinalEmCentavos: 5100,
        saldoRestanteEmCentavos: 11900,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        dataHoraFim: '2026-10-22T11:00:00.000Z',
        intervaloAposMinutos: 30,
        profissionalId: ID_PROFISSIONAL_PADRAO,
        profissionalNome: 'Tais Romagnoli',
        status: 'concluido',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: '2026-10-20T10:00:00.000Z',
        updatedAt: '2026-10-20T10:00:00.000Z',
      });

      await expect(
        atualizarStatusAgendamento(
          { agendamentoId: agConcluido.id, novoStatus: 'confirmado' },
          adminUser,
          repo,
        ),
      ).rejects.toThrow(/Transição de status inválida/);
    });
  });

  describe('Bloqueio por contraindicação na confirmação de agendamento', () => {
    let anamneseRepo: InMemoryAnamneseRepository;

    const criarAgendamentoPendente = async (id = 'ag-contraindicacao') =>
      repo.salvar({
        id,
        clienteId: clienteUser.uid,
        clienteNome: clienteUser.nome,
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        valorSinalEmCentavos: 5100,
        saldoRestanteEmCentavos: 11900,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        dataHoraFim: '2026-10-22T11:00:00.000Z',
        intervaloAposMinutos: 30,
        profissionalId: ID_PROFISSIONAL_PADRAO,
        profissionalNome: 'Tais Romagnoli',
        status: 'pendente',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: '2026-10-20T10:00:00.000Z',
        updatedAt: '2026-10-20T10:00:00.000Z',
      });

    beforeEach(() => {
      anamneseRepo = new InMemoryAnamneseRepository();
    });

    it('impede confirmação de agendamento pendente (HTTP 422) quando a ficha exigir liberação médica', async () => {
      await criarAgendamentoPendente('ag-bloqueado-1');

      await salvarFichaAnamneseService({
        input: {
          dados: {
            ...INITIAL_ANAMNESE_DATA,
            tratamentoOncologico: { resposta: true, detalhes: 'Em tratamento oncológico' },
            consentimentoConfirmado: true,
          },
        },
        usuarioAutenticado: {
          ...clienteUser,
          role: 'cliente',
          isClient: true,
        },
        repo: anamneseRepo,
      });

      await expect(
        atualizarStatusAgendamento(
          { agendamentoId: 'ag-bloqueado-1', novoStatus: 'confirmado' },
          adminUser,
          repo,
          notifRepo,
          undefined,
          anamneseRepo,
        ),
      ).rejects.toMatchObject({
        statusCode: 422,
        message: expect.stringMatching(/liberação médica/i),
      });

      const persistido = await repo.buscarPorId('ag-bloqueado-1');
      expect(persistido?.status).toBe('pendente');
    });

    it('impede confirmação também para condição circulatória ou cardíaca sem liberação e libera após aprovação da administradora', async () => {
      await criarAgendamentoPendente('ag-cardiaco-1');

      await salvarFichaAnamneseService({
        input: {
          dados: {
            ...INITIAL_ANAMNESE_DATA,
            doencasCardiacas: { resposta: true, detalhes: 'Uso de marca-passo' },
            consentimentoConfirmado: true,
          },
        },
        usuarioAutenticado: {
          ...clienteUser,
          role: 'cliente',
          isClient: true,
        },
        repo: anamneseRepo,
      });

      // Bloqueado antes da aprovação médica
      await expect(
        atualizarStatusAgendamento(
          { agendamentoId: 'ag-cardiaco-1', novoStatus: 'confirmado' },
          adminUser,
          repo,
          notifRepo,
          undefined,
          anamneseRepo,
        ),
      ).rejects.toThrow(/liberação médica/i);

      // Administradora registra o aval médico recebido
      await registrarLiberacaoMedicaService({
        input: {
          clienteId: clienteUser.uid,
          aprovada: true,
          observacoes: 'Atestado do cardiologista validado.',
        },
        usuarioAutenticado: {
          ...adminUser,
          role: 'admin',
          isClient: false,
        },
        repo: anamneseRepo,
      });

      // Confirmação liberada após aprovação
      const confirmado = await atualizarStatusAgendamento(
        { agendamentoId: 'ag-cardiaco-1', novoStatus: 'confirmado' },
        adminUser,
        repo,
        notifRepo,
        undefined,
        anamneseRepo,
      );

      expect(confirmado.status).toBe('confirmado');
    });

    it('permite confirmação quando a ficha tem apenas pontos de atenção sem exigência médica ou quando não há ficha', async () => {
      await criarAgendamentoPendente('ag-sem-ficha');
      const confirmadoSemFicha = await atualizarStatusAgendamento(
        { agendamentoId: 'ag-sem-ficha', novoStatus: 'confirmado' },
        adminUser,
        repo,
        notifRepo,
        undefined,
        anamneseRepo,
      );
      expect(confirmadoSemFicha.status).toBe('confirmado');
      repo.limpar();

      await salvarFichaAnamneseService({
        input: {
          dados: {
            ...INITIAL_ANAMNESE_DATA,
            alergiasProdutos: { resposta: true, detalhes: 'Óleo de eucalipto' },
            gestanteOuLactante: { resposta: true, detalhes: '22 semanas de gestação' },
            consentimentoConfirmado: true,
          },
        },
        usuarioAutenticado: {
          ...clienteUser,
          role: 'cliente',
          isClient: true,
        },
        repo: anamneseRepo,
      });

      await criarAgendamentoPendente('ag-alergia-ok');
      const confirmadoComAlertaLeve = await atualizarStatusAgendamento(
        { agendamentoId: 'ag-alergia-ok', novoStatus: 'confirmado' },
        adminUser,
        repo,
        notifRepo,
        undefined,
        anamneseRepo,
      );
      expect(confirmadoComAlertaLeve.status).toBe('confirmado');
    });

    it('permite cancelar agendamento pendente mesmo quando a ficha exige liberação médica', async () => {
      await criarAgendamentoPendente('ag-cancelar-pendente');

      await salvarFichaAnamneseService({
        input: {
          dados: {
            ...INITIAL_ANAMNESE_DATA,
            problemasCirculatorios: { resposta: true, detalhes: 'Suspeita de trombose' },
            consentimentoConfirmado: true,
          },
        },
        usuarioAutenticado: {
          ...clienteUser,
          role: 'cliente',
          isClient: true,
        },
        repo: anamneseRepo,
      });

      const cancelado = await atualizarStatusAgendamento(
        { agendamentoId: 'ag-cancelar-pendente', novoStatus: 'cancelado', motivo: 'Sem laudo' },
        adminUser,
        repo,
        notifRepo,
        undefined,
        anamneseRepo,
      );

      expect(cancelado.status).toBe('cancelado');
    });

    it('impede criação presencial já confirmada quando a ficha do cliente exigir liberação médica sem aprovação', async () => {
      await salvarFichaAnamneseService({
        input: {
          dados: {
            ...INITIAL_ANAMNESE_DATA,
            tratamentoOncologico: { resposta: true, detalhes: 'Radioterapia recente' },
            consentimentoConfirmado: true,
          },
        },
        usuarioAutenticado: {
          ...clienteUser,
          role: 'cliente',
          isClient: true,
        },
        repo: anamneseRepo,
      });

      const inputPresencial = {
        clienteId: clienteUser.uid,
        clienteNome: clienteUser.nome,
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T14:00:00.000Z',
        metodoPagamento: 'presencial' as const,
        isencaoSinalAdmin: true,
      };

      await expect(
        solicitarAgendamentoComConfigTeste(
          inputPresencial,
          adminUser,
          repo,
          notifRepo,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          anamneseRepo,
        ),
      ).rejects.toMatchObject({
        statusCode: 422,
        message: expect.stringMatching(/liberação médica/i),
      });

      // Cliente comum solicitando pelo app continua podendo criar solicitação com status pendente
      const pendenteCliente = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-10-22T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
        notifRepo,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        anamneseRepo,
      );

      expect(pendenteCliente.status).toBe('pendente');
    });

    it('bloqueia cliente comum que tentar agendar informando clienteId de terceiro (HTTP 403)', async () => {
      await expect(
        solicitarAgendamentoComConfigTeste(
          {
            clienteId: 'outro-cliente-uid',
            servicoId: 'massagem-relaxante',
            servicoNome: 'Massagem Relaxante',
            duracaoMinutos: 60,
            valorTotalEmCentavos: 17000,
            dataHoraInicio: '2026-10-22T16:00:00.000Z',
            metodoPagamento: 'pix' as const,
          },
          clienteUser,
          repo,
          notifRepo,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          anamneseRepo,
        ),
      ).rejects.toMatchObject({ statusCode: 403 });
    });
  });

  describe('Reserva Temporária durante o Pagamento do Sinal', () => {
    let auditoriaRepo: InMemoryAuditoriaRepository;

    beforeEach(() => {
      auditoriaRepo = new InMemoryAuditoriaRepository();
    });

    it('cria reserva temporária de 30 minutos para pagamento Pix de cliente', async () => {
      const dataRef = new Date('2026-11-25T10:00:00.000Z');
      const agendamento = await criarReservaComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-11-25T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
        notifRepo,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        dataRef,
        auditoriaRepo,
      );

      expect(agendamento.status).toBe('pendente');
      expect(agendamento.reservaExpiraEm).toBe('2026-11-25T10:30:00.000Z');

      const logs = await auditoriaRepo.listar({ acao: 'agendamento.reserva_temporaria_criada' });
      expect(logs).toHaveLength(1);
      expect(logs[0]?.recursoId).toBe(agendamento.id);
    });

    it('mantém o prazo de Pix em 30 minutos mesmo que o cliente envie outro valor', async () => {
      const dataRef = new Date('2026-11-25T10:00:00.000Z');
      const agendamento = await criarReservaComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-11-25T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
          tempoReservaMinutos: 15,
        },
        clienteUser,
        repo,
        notifRepo,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        dataRef,
      );

      expect(agendamento.reservaExpiraEm).toBe('2026-11-25T10:30:00.000Z');
    });

    it('bloqueia outro cliente de agendar no mesmo horário enquanto a reserva temporária estiver ativa', async () => {
      const dataRef = new Date('2026-11-25T10:00:00.000Z');
      await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-11-25T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        clienteUser,
        repo,
        notifRepo,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        dataRef,
      );

      const outroClienteUser: UserContext = {
        uid: 'outro-cliente-999',
        nome: 'Fernanda Lima',
        email: 'fernanda@exemplo.com',
        isAdmin: false,
      };

      // Tentativa 5 minutos após o início da reserva (ainda dentro dos 15 minutos)
      const dataTentativa = new Date('2026-11-25T10:05:00.000Z');

      await expect(
        solicitarAgendamentoComConfigTeste(
          {
            servicoId: 'drenagem-linfatica',
            servicoNome: 'Drenagem Linfática',
            duracaoMinutos: 60,
            valorTotalEmCentavos: 18000,
            dataHoraInicio: '2026-11-25T14:00:00.000Z',
            metodoPagamento: 'pix' as const,
          },
          outroClienteUser,
          repo,
          notifRepo,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          dataTentativa,
        ),
      ).rejects.toThrow(
        'O horário selecionado não está disponível devido a outro agendamento ou intervalo de manutenção de 30 minutos.',
      );
    });

    it('libera o horário para novo agendamento após a expiração da reserva temporária', async () => {
      const dataCriacao = new Date('2026-11-25T10:00:00.000Z');
      await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-11-25T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
          tempoReservaMinutos: 15,
        },
        clienteUser,
        repo,
        notifRepo,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        dataCriacao,
      );

      const outroClienteUser: UserContext = {
        uid: 'outro-cliente-999',
        nome: 'Fernanda Lima',
        email: 'fernanda@exemplo.com',
        isAdmin: false,
      };

      // Tentativa 31 minutos depois (reserva temporária já expirou)
      const dataTentativa = new Date('2026-11-25T10:31:00.000Z');

      const novoAgendamento = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'drenagem-linfatica',
          servicoNome: 'Drenagem Linfática',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 18000,
          dataHoraInicio: '2026-11-25T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
        },
        outroClienteUser,
        repo,
        notifRepo,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        dataTentativa,
      );

      expect(novoAgendamento.id).toBeDefined();
      expect(novoAgendamento.clienteId).toBe('outro-cliente-999');
      expect(novoAgendamento.status).toBe('pendente');
    });

    it('expirarReservasTemporariasService cancela agendamentos com reserva pendente expirada', async () => {
      const dataCriacao = new Date('2026-11-25T10:00:00.000Z');
      const ag1 = await solicitarAgendamentoComConfigTeste(
        {
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-11-25T14:00:00.000Z',
          metodoPagamento: 'pix' as const,
          tempoReservaMinutos: 30,
        },
        clienteUser,
        repo,
        notifRepo,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        dataCriacao,
      );

      // Agendamento presencial confirmado (não deve ser cancelado)
      const agConfirmado = await solicitarAgendamentoComConfigTeste(
        {
          clienteId: 'cliente-presencial',
          clienteNome: 'Cliente Presencial',
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          duracaoMinutos: 60,
          valorTotalEmCentavos: 17000,
          dataHoraInicio: '2026-11-25T16:00:00.000Z',
          metodoPagamento: 'presencial' as const,
          isencaoSinalAdmin: true,
        },
        adminUser,
        repo,
        notifRepo,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        dataCriacao,
      );

      expect(agConfirmado.status).toBe('confirmado');

      // Momento 20 minutos após a criação (ag1 expirou)
      const dataRotina = new Date('2026-11-25T10:31:00.000Z');
      const expirados = await expirarReservasTemporariasService(
        repo,
        dataRotina,
        auditoriaRepo,
        notifRepo,
      );

      expect(expirados).toHaveLength(1);
      expect(expirados[0]?.id).toBe(ag1.id);
      expect(expirados[0]?.status).toBe('cancelado');
      expect(expirados[0]?.motivoCancelamento).toContain(
        'Tempo limite da reserva temporária expirado',
      );

      const ag1Salvo = await repo.buscarPorId(ag1.id);
      expect(ag1Salvo?.status).toBe('cancelado');

      const agConfSalvo = await repo.buscarPorId(agConfirmado.id);
      expect(agConfSalvo?.status).toBe('confirmado');

      // Verifica auditoria de cancelamento por expiração
      const logs = await auditoriaRepo.listar({ acao: 'agendamento.reserva_temporaria_expirada' });
      expect(logs).toHaveLength(1);
      expect(logs[0]?.recursoId).toBe(ag1.id);
    });
  });
});
