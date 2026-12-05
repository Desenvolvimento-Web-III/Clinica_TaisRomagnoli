import { describe, expect, it, beforeEach } from 'vitest';
import {
  CONFIGURACAO_HORARIOS_PADRAO,
  INITIAL_ANAMNESE_DATA,
  type Agendamento,
  type FichaAnamneseRecord,
} from '@clinica/shared';
import {
  AgendamentoBusinessError,
  atualizarStatusAgendamento,
  solicitarNovoAgendamento,
} from '../src/modules/agendamentos/agendamentos-service.js';
import { InMemoryAgendamentosRepository } from '../src/modules/agendamentos/agendamentos-repository.js';
import { InMemoryAnamneseRepository } from '../src/modules/anamnese/anamnese-repository.js';
import { InMemoryBloqueiosRepository } from '../src/modules/agenda/bloqueios-repository.js';
import { InMemoryHorariosFixosRepository } from '../src/modules/agenda/horarios-fixos-repository.js';

/**
 * Simula o controle transacional serializado do Firestore (`firestore.runTransaction` com lock em
 * `controleAgenda/{profissionalId}`) para validar concorrência real sob chamadas simultâneas.
 */
function criarExecutorTransacional() {
  let fila: Promise<unknown> = Promise.resolve();
  return function executarEmTransacao<T>(operacao: () => Promise<T>): Promise<T> {
    const proxima = fila.then(operacao, operacao);
    fila = proxima.then(
      () => undefined,
      () => undefined,
    );
    return proxima;
  };
}

function criarFichaValida(clienteId: string): FichaAnamneseRecord {
  return {
    ...INITIAL_ANAMNESE_DATA,
    consentimentoConfirmado: true,
    clienteId,
    submittedAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    pontosAtencao: [],
    exigeLiberacaoMedica: false,
    contraindicacoes: [],
    liberacaoMedicaAprovada: false,
  };
}

describe('Concorrência de agendamentos (duas confirmações simultâneas no mesmo horário)', () => {
  let repo: InMemoryAgendamentosRepository;
  let anamneseRepo: InMemoryAnamneseRepository;
  let bloqueiosRepo: InMemoryBloqueiosRepository;
  let fixosRepo: InMemoryHorariosFixosRepository;
  let executarEmTransacao: ReturnType<typeof criarExecutorTransacional>;

  const dataReferencia = new Date('2026-11-15T10:00:00.000Z');
  const horarioAlvo = '2026-11-16T10:00:00.000Z'; // Segunda-feira, turno manhã

  beforeEach(async () => {
    repo = new InMemoryAgendamentosRepository();
    anamneseRepo = new InMemoryAnamneseRepository();
    bloqueiosRepo = new InMemoryBloqueiosRepository();
    fixosRepo = new InMemoryHorariosFixosRepository();
    executarEmTransacao = criarExecutorTransacional();

    await anamneseRepo.salvar('cliente-a', criarFichaValida('cliente-a'));
    await anamneseRepo.salvar('cliente-b', criarFichaValida('cliente-b'));
  });

  it('permite apenas uma reserva quando dois clientes solicitam simultaneamente o mesmo horário', async () => {
    const payloadBase = {
      servicoId: 'massagem-relaxante',
      servicoNome: 'Massagem Relaxante',
      duracaoMinutos: 60,
      valorTotalEmCentavos: 18000,
      dataHoraInicio: horarioAlvo,
      metodoPagamento: 'pix' as const,
      profissionalId: 'prof-tais-romagnoli',
      profissionalNome: 'Tais Romagnoli',
    };

    const resultados = await Promise.allSettled([
      executarEmTransacao(() =>
        solicitarNovoAgendamento(
          payloadBase,
          { uid: 'cliente-a', nome: 'Ana Silva', email: 'ana@exemplo.com', isAdmin: false },
          repo,
          undefined,
          undefined,
          bloqueiosRepo,
          fixosRepo,
          CONFIGURACAO_HORARIOS_PADRAO,
          undefined,
          anamneseRepo,
          dataReferencia,
        ),
      ),
      executarEmTransacao(() =>
        solicitarNovoAgendamento(
          payloadBase,
          { uid: 'cliente-b', nome: 'Bruno Costa', email: 'bruno@exemplo.com', isAdmin: false },
          repo,
          undefined,
          undefined,
          bloqueiosRepo,
          fixosRepo,
          CONFIGURACAO_HORARIOS_PADRAO,
          undefined,
          anamneseRepo,
          dataReferencia,
        ),
      ),
    ]);

    const aprovados = resultados.filter((r) => r.status === 'fulfilled');
    const rejeitados = resultados.filter((r) => r.status === 'rejected');

    expect(aprovados).toHaveLength(1);
    expect(rejeitados).toHaveLength(1);

    const erro = (rejeitados[0] as PromiseRejectedResult).reason as AgendamentoBusinessError;
    expect(erro).toBeInstanceOf(AgendamentoBusinessError);
    expect(erro.statusCode).toBe(409);

    const salvos = await repo.listarPorProfissionalEData('prof-tais-romagnoli', '2026-11-16');
    expect(salvos).toHaveLength(1);
  });

  it('permite apenas uma reserva quando duas solicitações simultâneas colidem no intervalo de 30 minutos', async () => {
    const resultados = await Promise.allSettled([
      executarEmTransacao(() =>
        solicitarNovoAgendamento(
          {
            servicoId: 'massagem-relaxante',
            servicoNome: 'Massagem Relaxante',
            duracaoMinutos: 60,
            valorTotalEmCentavos: 18000,
            dataHoraInicio: '2026-11-16T09:00:00.000Z',
            metodoPagamento: 'pix',
            profissionalId: 'prof-tais-romagnoli',
            profissionalNome: 'Tais Romagnoli',
          },
          { uid: 'cliente-a', nome: 'Ana Silva', isAdmin: false },
          repo,
          undefined,
          undefined,
          bloqueiosRepo,
          fixosRepo,
          CONFIGURACAO_HORARIOS_PADRAO,
          undefined,
          anamneseRepo,
          dataReferencia,
        ),
      ),
      executarEmTransacao(() =>
        solicitarNovoAgendamento(
          {
            servicoId: 'massagem-relaxante',
            servicoNome: 'Massagem Relaxante',
            duracaoMinutos: 60,
            valorTotalEmCentavos: 18000,
            // 10:00 invade o intervalo de 30 min (10:00–10:30) da sessão das 09:00–10:00
            dataHoraInicio: '2026-11-16T10:00:00.000Z',
            metodoPagamento: 'pix',
            profissionalId: 'prof-tais-romagnoli',
            profissionalNome: 'Tais Romagnoli',
          },
          { uid: 'cliente-b', nome: 'Bruno Costa', isAdmin: false },
          repo,
          undefined,
          undefined,
          bloqueiosRepo,
          fixosRepo,
          CONFIGURACAO_HORARIOS_PADRAO,
          undefined,
          anamneseRepo,
          dataReferencia,
        ),
      ),
    ]);

    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejeitados = resultados.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(rejeitados).toHaveLength(1);
    expect((rejeitados[0]?.reason as AgendamentoBusinessError).statusCode).toBe(409);

    const salvos = await repo.listarPorProfissionalEData('prof-tais-romagnoli', '2026-11-16');
    expect(salvos).toHaveLength(1);
  });

  it('impede dupla confirmação simultânea de dois agendamentos pendentes no mesmo horário', async () => {
    const baseAgendamento: Omit<Agendamento, 'id' | 'clienteId' | 'clienteNome'> = {
      servicoId: 'massagem-relaxante',
      servicoNome: 'Massagem Relaxante',
      duracaoMinutos: 60,
      valorTotalEmCentavos: 18000,
      valorSinalEmCentavos: 5400,
      saldoRestanteEmCentavos: 12600,
      dataHoraInicio: horarioAlvo,
      dataHoraFim: '2026-11-16T11:00:00.000Z',
      intervaloAposMinutos: 30,
      profissionalId: 'prof-tais-romagnoli',
      profissionalNome: 'Tais Romagnoli',
      status: 'pendente',
      metodoPagamento: 'pix',
      origem: 'app_cliente',
      sinalIsento: false,
      createdAt: '2026-11-15T09:00:00.000Z',
      updatedAt: '2026-11-15T09:00:00.000Z',
    };

    await repo.salvar({
      ...baseAgendamento,
      id: 'ag-pendente-1',
      clienteId: 'cliente-a',
      clienteNome: 'Ana Silva',
    });
    await repo.salvar({
      ...baseAgendamento,
      id: 'ag-pendente-2',
      clienteId: 'cliente-b',
      clienteNome: 'Bruno Costa',
    });

    const adminUser = { uid: 'admin-tais', isAdmin: true };

    const resultados = await Promise.allSettled([
      executarEmTransacao(() =>
        atualizarStatusAgendamento(
          { agendamentoId: 'ag-pendente-1', novoStatus: 'confirmado' },
          adminUser,
          repo,
          undefined,
          dataReferencia,
          anamneseRepo,
        ),
      ),
      executarEmTransacao(() =>
        atualizarStatusAgendamento(
          { agendamentoId: 'ag-pendente-2', novoStatus: 'confirmado' },
          adminUser,
          repo,
          undefined,
          dataReferencia,
          anamneseRepo,
        ),
      ),
    ]);

    const confirmados = resultados.filter((r) => r.status === 'fulfilled');
    const bloqueados = resultados.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );

    expect(confirmados).toHaveLength(1);
    expect(bloqueados).toHaveLength(1);
    expect((bloqueados[0]?.reason as AgendamentoBusinessError).statusCode).toBe(409);

    const todos = await repo.listarPorProfissionalEData('prof-tais-romagnoli', '2026-11-16');
    expect(todos.filter((a) => a.status === 'confirmado')).toHaveLength(1);
  });
});
