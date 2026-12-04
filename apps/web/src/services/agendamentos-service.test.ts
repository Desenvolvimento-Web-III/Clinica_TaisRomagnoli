import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  mapBackendAgendamentoToUi,
  getFunctionsBaseUrl,
  solicitarAgendamentoBackend,
  atualizarStatusAgendamentoBackend,
  cancelarAgendamentoBackend,
  alterarAgendamentoBackend,
  listarAgendamentosBackend,
  criarAgendamentoApi,
  criarAgendamento,
  carregarAgendamentos,
} from './agendamentos-service';
import type { Agendamento as SharedAgendamento } from '@clinica/shared';
import { environment } from '@/config/env';

const { mockGetDocs, mockCollection, mockQuery, mockWhere, mockOrderBy, mockAuth } = vi.hoisted(
  () => ({
    mockGetDocs: vi.fn(),
    mockCollection: vi.fn(),
    mockQuery: vi.fn(),
    mockWhere: vi.fn(),
    mockOrderBy: vi.fn(),
    mockAuth: {
      currentUser: { uid: 'user-456', getIdToken: async () => 'fake-jwt-token' } as {
        uid: string;
        getIdToken: () => Promise<string>;
      } | null,
    },
  }),
);

vi.mock('firebase/firestore', () => ({
  collection: (...args: unknown[]) => mockCollection(...args),
  doc: vi.fn(),
  getDoc: vi.fn(),
  getDocs: (...args: unknown[]) => mockGetDocs(...args),
  orderBy: (...args: unknown[]) => mockOrderBy(...args),
  query: (...args: unknown[]) => mockQuery(...args),
  setDoc: vi.fn(),
  where: (...args: unknown[]) => mockWhere(...args),
}));

vi.mock('@/lib/firebase', () => ({ auth: mockAuth, db: { app: {} } }));
vi.mock('@/config/env', () => ({
  environment: {
    firebase: { projectId: 'demo-clinica-tests' },
    useFirebaseEmulators: true,
    availabilityApiBaseUrl: 'https://api.clinica.test',
  },
}));

describe('agendamentos-service', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    global.fetch = vi.fn();
    mockAuth.currentUser = { uid: 'user-456', getIdToken: async () => 'fake-jwt-token' };
  });

  const agendamentoMock: SharedAgendamento = {
    id: 'ag-123',
    clienteId: 'user-456',
    clienteNome: 'Mariana Silva',
    servicoId: 'massagem-relaxante',
    servicoNome: 'Massagem Relaxante',
    duracaoMinutos: 60,
    valorTotalEmCentavos: 17000,
    valorSinalEmCentavos: 5100,
    saldoRestanteEmCentavos: 11900,
    dataHoraInicio: '2026-10-22T10:00:00.000Z',
    dataHoraFim: '2026-10-22T11:00:00.000Z',
    intervaloAposMinutos: 30,
    profissionalId: 'prof-tais-romagnoli',
    profissionalNome: 'Tais Romagnoli',
    status: 'confirmado',
    statusPagamento: 'pago',
    metodoPagamento: 'pix',
    origem: 'app_cliente',
    sinalIsento: false,
    observacoes: 'Preferência por óleo neutro',
    createdAt: '2026-10-17T12:00:00.000Z',
    updatedAt: '2026-10-17T12:00:00.000Z',
  };

  it('mapBackendAgendamentoToUi converte corretamente para a estrutura esperada pela UI', () => {
    const ui = mapBackendAgendamentoToUi(agendamentoMock);

    expect(ui.id).toBe('ag-123');
    expect(ui.clienteId).toBe('user-456');
    expect(ui.servicoNome).toBe('Massagem Relaxante');
    expect(ui.valorTotal).toBe(170);
    expect(ui.sinalPago).toBe(51);
    expect(ui.status).toBe('confirmado');
    expect(ui.duracaoMinutos).toBe(60);
    expect(ui.observacao).toBe('Preferência por óleo neutro');
  });

  it('reconhece como pago um agendamento legado confirmado pelo webhook', () => {
    const ui = mapBackendAgendamentoToUi({
      ...agendamentoMock,
      statusPagamento: 'pendente',
      sinalPagoConfirmado: true,
      valorSinalPagoEmCentavos: 150,
    });

    expect(ui.statusPagamento).toBe('pago');
    expect(ui.sinalPago).toBe(1.5);
  });

  it('mapeia o valor do crédito efetivamente aplicado ao sinal', () => {
    const ui = mapBackendAgendamentoToUi({
      ...agendamentoMock,
      valorCreditoAplicadoEmCentavos: 2500,
    });

    expect(ui.creditoAplicadoAoSinal).toBe(25);
  });

  it('mapeia o prazo da reserva Pix para o cartão do agendamento', () => {
    const ui = mapBackendAgendamentoToUi({
      ...agendamentoMock,
      reservaExpiraEm: { toMillis: () => Date.parse('2026-12-04T15:20:00.000Z') },
    });

    expect(ui.reservaExpiraEm).toBe('2026-12-04T15:20:00.000Z');
  });

  it('getFunctionsBaseUrl respeita a configuração Firebase e só usa emuladores quando configurados', () => {
    const projectId = environment.firebase?.projectId || 'demo-clinica-local';
    if (!environment.firebase?.projectId) {
      expect(() => getFunctionsBaseUrl()).toThrow('Firebase não está configurado.');
      return;
    }
    const expectedUrl = environment.useFirebaseEmulators
      ? `http://127.0.0.1:5001/${projectId}/us-central1`
      : `https://us-central1-${projectId}.cloudfunctions.net`;
    expect(getFunctionsBaseUrl()).toBe(expectedUrl);
  });

  it('solicitarAgendamentoBackend executa requisição POST com sucesso', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ dados: agendamentoMock }),
    } as Response);

    const resultado = await solicitarAgendamentoBackend(
      {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix',
      },
      'fake-jwt-token',
    );

    expect(resultado.sucesso).toBe(true);
    expect(resultado.dados?.id).toBe('ag-123');
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/solicitarAgendamento'),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer fake-jwt-token',
        }),
      }),
    );
  });

  it('criarAgendamentoApi usa o endpoint Coolify e encaminha o cliente selecionado', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ dados: agendamentoMock }),
    } as Response);

    const resultado = await criarAgendamentoApi(
      {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'presencial',
      },
      'cliente-789',
    );

    expect(resultado.sucesso).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.clinica.test/solicitarAgendamento',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"clienteId":"cliente-789"'),
      }),
    );
    const corpo = JSON.parse(vi.mocked(global.fetch).mock.calls[0]?.[1]?.body as string) as Record<
      string,
      unknown
    >;
    expect(corpo.metodoPagamento).toBe('presencial');
    expect(corpo).not.toHaveProperty('isencaoSinalAdmin');
  });

  it('solicitarAgendamentoBackend repassa a mensagem e os campos inválidos informados pelo backend', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        error: 'Dados do agendamento inválidos.',
        detalhes: [{ campo: 'valorTotalEmCentavos', mensagem: 'Valor total obrigatório.' }],
      }),
    } as Response);

    const resultado = await solicitarAgendamentoBackend(
      {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix',
      },
      'fake-jwt-token',
    );

    expect(resultado.sucesso).toBe(false);
    expect(resultado.erro).toBe(
      'Dados do agendamento inválidos. valorTotalEmCentavos: Valor total obrigatório.',
    );
  });

  it('cancelarAgendamentoBackend executa POST com cancelamento', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ dados: { ...agendamentoMock, status: 'cancelado' } }),
    } as Response);

    const resultado = await cancelarAgendamentoBackend(
      { agendamentoId: 'ag-123', motivo: 'Imprevisto de trabalho' },
      'fake-jwt-token',
    );

    expect(resultado.sucesso).toBe(true);
    expect(resultado.dados?.status).toBe('cancelado');
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.clinica.test/cancelarAgendamento',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('alterarAgendamentoBackend executa POST com reagendamento', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        dados: { ...agendamentoMock, dataHoraInicio: '2026-10-23T14:00:00.000Z' },
      }),
    } as Response);

    const resultado = await alterarAgendamentoBackend(
      { agendamentoId: 'ag-123', novaDataHoraInicio: '2026-10-23T14:00:00.000Z' },
      'fake-jwt-token',
    );

    expect(resultado.sucesso).toBe(true);
    expect(resultado.dados?.dataHoraInicio).toBe('2026-10-23T14:00:00.000Z');
  });

  it('listarAgendamentosBackend consulta diretamente os agendamentos do usuário no Firestore', async () => {
    mockCollection.mockReturnValue({});
    mockWhere.mockReturnValue({});
    mockOrderBy.mockReturnValue({});
    mockQuery.mockReturnValue({});
    mockGetDocs.mockResolvedValue({
      docs: [{ id: agendamentoMock.id, data: () => agendamentoMock }],
    });

    const resultado = await listarAgendamentosBackend('fake-jwt-token');

    expect(resultado.sucesso).toBe(true);
    expect(resultado.dados).toHaveLength(1);
    expect(resultado.dados[0]?.id).toBe('ag-123');
    expect(mockWhere).toHaveBeenCalledWith('clienteId', '==', 'user-456');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('não cria agendamento local quando falta autenticação', async () => {
    const resultado = await criarAgendamento(
      {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix',
      },
      null,
    );

    expect(resultado.sucesso).toBe(false);
    expect(resultado.erro).toMatch(/entre na sua conta/i);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('carregarAgendamentos busca do localStorage se offline ou sem usuário', async () => {
    const carregados = await carregarAgendamentos('user-inexistente');
    expect(carregados.agendamentos).toEqual([]);
    expect(carregados.sincronizadoComBackend).toBe(false);
  });

  it('solicitarAgendamentoBackend repassa statusCode 422 e marca networkError apenas em falha de rede', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({ error: 'Liberação médica obrigatória.' }),
    } as Response);

    const res422 = await solicitarAgendamentoBackend(
      {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'presencial',
        isencaoSinalAdmin: true,
      },
      'fake-jwt-token',
    );

    expect(res422.sucesso).toBe(false);
    expect(res422.statusCode).toBe(422);
    expect(res422.networkError).toBeUndefined();

    global.fetch = vi.fn().mockRejectedValue(new Error('Failed to fetch'));
    const resNetwork = await solicitarAgendamentoBackend(
      {
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 17000,
        dataHoraInicio: '2026-10-22T10:00:00.000Z',
        metodoPagamento: 'pix',
      },
      'fake-jwt-token',
    );

    expect(resNetwork.sucesso).toBe(false);
    expect(resNetwork.networkError).toBe(true);
  });

  it('atualizarStatusAgendamentoBackend envia POST e repassa erro 422 de contraindicação', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({
        error: 'Não é possível confirmar o agendamento sem liberação médica.',
      }),
    } as Response);

    const resultadoBloqueio = await atualizarStatusAgendamentoBackend(
      { agendamentoId: 'ag-123', novoStatus: 'confirmado' },
      'admin-jwt',
    );

    expect(resultadoBloqueio.sucesso).toBe(false);
    expect(resultadoBloqueio.statusCode).toBe(422);
    expect(resultadoBloqueio.erro).toContain('liberação médica');
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.clinica.test/atualizarStatusAgendamento',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('não tenta Cloud Functions remoto se a API do Coolify não estiver configurada', async () => {
    const apiUrlOriginal = environment.availabilityApiBaseUrl;
    const emuladoresOriginal = environment.useFirebaseEmulators;
    Object.defineProperty(environment, 'availabilityApiBaseUrl', {
      configurable: true,
      value: null,
    });
    Object.defineProperty(environment, 'useFirebaseEmulators', {
      configurable: true,
      value: false,
    });

    try {
      const resultado = await atualizarStatusAgendamentoBackend(
        { agendamentoId: 'ag-123', novoStatus: 'confirmado' },
        'admin-jwt',
      );

      expect(resultado.sucesso).toBe(false);
      expect(resultado.erro).toBe('A API do Coolify não está configurada.');
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(environment, 'availabilityApiBaseUrl', {
        configurable: true,
        value: apiUrlOriginal,
      });
      Object.defineProperty(environment, 'useFirebaseEmulators', {
        configurable: true,
        value: emuladoresOriginal,
      });
    }
  });

  it('listarAgendamentosBackend limita a consulta ao cliente solicitado', async () => {
    mockCollection.mockReturnValue({});
    mockWhere.mockReturnValue({});
    mockOrderBy.mockReturnValue({});
    mockQuery.mockReturnValue({});
    mockGetDocs.mockResolvedValue({ docs: [] });

    await listarAgendamentosBackend('admin-jwt', 'user-456');

    expect(mockWhere).toHaveBeenCalledWith('clienteId', '==', 'user-456');
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
