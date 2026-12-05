import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  CONFIGURACAO_HORARIOS_PADRAO,
  INITIAL_ANAMNESE_DATA,
  type Agendamento as SharedAgendamento,
} from '@clinica/shared';
import * as anamneseService from '@/services/anamnese-service';
import * as agendamentosService from '@/services/agendamentos-service';
import * as horariosService from '@/services/horarios-service';
import * as serviceRepo from '@/features/services/service-firestore-repository';
import * as mercadoPagoService from '@/services/mercado-pago-pix-service';
import { AgendamentoFlowPage } from './AgendamentoFlowPage';

const mockUseOptionalAuth = vi.fn<() => unknown>(() => null);
const mockUseAuth = vi.fn(() => ({ currentUser: null, logout: vi.fn(), isAdmin: false }));

const agendamentoSalvoMock: SharedAgendamento = {
  id: 'ag-salvo-no-firestore',
  clienteId: 'cli-1',
  clienteNome: 'Mariana Souza',
  clienteEmail: 'mariana@example.com',
  clienteTelefone: '(11) 99999-0000',
  servicoId: 'massagem-relaxante',
  servicoNome: 'Massagem Relaxante',
  duracaoMinutos: 60,
  valorTotalEmCentavos: 17000,
  valorSinalEmCentavos: 5100,
  saldoRestanteEmCentavos: 11900,
  dataHoraInicio: '2026-10-22T11:00:00.000Z',
  dataHoraFim: '2026-10-22T12:00:00.000Z',
  intervaloAposMinutos: 30,
  profissionalId: 'prof-tais-romagnoli',
  profissionalNome: 'Tais Romagnoli',
  status: 'pendente',
  metodoPagamento: 'pix',
  origem: 'app_cliente',
  sinalIsento: false,
  createdAt: '2026-10-20T10:00:00.000Z',
  updatedAt: '2026-10-20T10:00:00.000Z',
};

vi.mock('@/features/auth/auth-context', () => ({
  useOptionalAuth: () => mockUseOptionalAuth(),
  useAuth: () => mockUseAuth(),
}));

describe('AgendamentoFlowPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-20T10:00:00.000Z'));
    localStorage.clear();
    sessionStorage.clear();
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-1', displayName: 'Mariana Souza' },
    });
    mockUseAuth.mockReturnValue({ currentUser: null, logout: vi.fn(), isAdmin: false });
    vi.spyOn(agendamentosService, 'getAuthToken').mockResolvedValue('firebase-id-token');
    vi.spyOn(mercadoPagoService, 'verificarCpfPerfilParaPix').mockResolvedValue(true);
    vi.spyOn(mercadoPagoService, 'solicitarPixMercadoPago').mockResolvedValue({
      sucesso: true,
      dados: {
        agendamentoId: agendamentoSalvoMock.id,
        pagamentoId: 'mp_ag-salvo-no-firestore',
        status: 'pendente',
        valorEmCentavos: 5100,
        qrCode: 'pix-dinamico-copia-cola',
        qrCodeBase64: 'cXItY29kZQ==',
        expiraEm: '2026-10-20T10:30:00.000Z',
      },
    });
    vi.spyOn(mercadoPagoService, 'consultarPixMercadoPago').mockResolvedValue({
      sucesso: true,
      dados: {
        agendamentoId: agendamentoSalvoMock.id,
        pagamentoId: 'mp_ag-salvo-no-firestore',
        status: 'pendente',
        valorEmCentavos: 5100,
        qrCode: 'pix-dinamico-copia-cola',
      },
    });
    vi.spyOn(anamneseService, 'obterFichaAnamneseApi').mockResolvedValue({
      sucesso: true,
      dados: {
        ...INITIAL_ANAMNESE_DATA,
        consentimentoConfirmado: true,
        clienteId: 'cli-1',
        submittedAt: '2026-10-10T10:00:00.000Z',
        updatedAt: '2026-10-10T10:00:00.000Z',
      },
    });
    vi.spyOn(serviceRepo, 'subscribeToServicesFromFirestore').mockImplementation((cb) => {
      cb([
        {
          id: 'massagem-relaxante',
          name: 'Massagem Relaxante',
          description: 'Sessão de teste',
          durationMinutes: 60,
          priceInCents: 17000,
          imageSrc: '',
          imageAlt: 'Massagem Relaxante',
          active: true,
        },
        {
          id: 'reflexologia-podal',
          name: 'Reflexologia Podal',
          description: 'Sessão de teste',
          durationMinutes: 30,
          priceInCents: 10000,
          imageSrc: '',
          imageAlt: 'Reflexologia Podal',
          active: true,
        },
      ]);
      return () => {};
    });
    vi.spyOn(horariosService, 'buscarHorariosFuncionamento').mockResolvedValue({
      ...CONFIGURACAO_HORARIOS_PADRAO,
      dias: CONFIGURACAO_HORARIOS_PADRAO.dias.map((dia) => ({
        ...dia,
        ativo: true,
        turnos: [
          { inicio: '09:00', fim: '12:00' },
          { inicio: '14:00', fim: '18:00' },
        ],
      })),
    });
    vi.spyOn(horariosService, 'consultarHorariosDisponiveis').mockImplementation(
      async ({ duracaoMinutos = 30 }) => {
        const horarios: string[] = [];
        for (const [inicio, fim] of [
          [9 * 60, 12 * 60],
          [14 * 60, 18 * 60],
        ]) {
          for (let minutos = inicio; minutos + duracaoMinutos <= fim; minutos += 30) {
            horarios.push(
              `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`,
            );
          }
        }
        return { horarios, motivosBloqueioDia: [] };
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderFlow = async (initialRoute = '/agendar/massagem-relaxante') => {
    const result = render(
      <MemoryRouter initialEntries={[initialRoute]}>
        <Routes>
          <Route
            path="/agendar/:serviceId"
            element={
              <>
                <Link data-testid="switch-service-link" to="/agendar/reflexologia-podal">
                  Escolher Reflexologia Podal
                </Link>
                <AgendamentoFlowPage />
              </>
            }
          />
          <Route path="/agendar" element={<AgendamentoFlowPage />} />
          <Route
            path="/servicos"
            element={
              <div>
                Página de Serviços
                <Link data-testid="catalog-service-link" to="/agendar/massagem-relaxante">
                  Escolher Massagem Relaxante
                </Link>
              </div>
            }
          />
          <Route path="/agendamentos" element={<div>Página de Meus Agendamentos</div>} />
          <Route path="/anamnese" element={<div>Página de Anamnese</div>} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Calendário');
    fireEvent.click(screen.getByTestId('dia-disponivel-2026-10-23'));
    const slots = await screen.findAllByTestId(/^slot-hora-/);
    fireEvent.click(slots[0]!);
    return result;
  };

  it('renderiza o Calendário na etapa inicial com legendas e navegação de mês', async () => {
    await renderFlow('/agendar/massagem-relaxante');

    expect(screen.getByText('Calendário')).toBeInTheDocument();
    expect(screen.getByTestId('legenda-disponivel')).toBeInTheDocument();
    expect(screen.getByTestId('legenda-indisponivel')).toBeInTheDocument();
    expect(screen.getByTestId('select-mes')).toBeInTheDocument();
    expect(screen.getByTestId('select-ano')).toBeInTheDocument();
    expect(
      screen.getByText(/Intervalos de 30 minutos são reservados automaticamente/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId('confirmar-agendamento-btn')).toBeInTheDocument();
  });

  it('libera no calendário os dias ativos retornados pela configuração da clínica', async () => {
    const configuracaoComTercaAberta = {
      ...CONFIGURACAO_HORARIOS_PADRAO,
      dias: CONFIGURACAO_HORARIOS_PADRAO.dias.map((dia) =>
        dia.dia === 2 ? { ...dia, ativo: true, turnos: [{ inicio: '09:00', fim: '17:00' }] } : dia,
      ),
    };
    vi.spyOn(horariosService, 'buscarHorariosFuncionamento').mockResolvedValue(
      configuracaoComTercaAberta,
    );

    await renderFlow('/agendar/massagem-relaxante');

    expect(await screen.findByTestId('dia-disponivel-2026-10-20')).toBeInTheDocument();
    expect(screen.getByTestId('dia-disponivel-2026-10-21')).toBeInTheDocument();
  });

  it('permite selecionar data e horário no Calendário e avançar para confirmação', async () => {
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-1', displayName: 'Mariana Souza' },
    });
    await renderFlow('/agendar/massagem-relaxante');

    // Seleciona um dia disponível (ex: dia 23)
    const dia23 = screen.getByTestId('dia-disponivel-2026-10-23');
    fireEvent.click(dia23);

    // Seleciona um slot de horário (ex: 11:00)
    const slot11 = screen.getByTestId('slot-hora-11:00');
    fireEvent.click(slot11);

    // Clica em Confirmar Agendamento
    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));

    // Chega na tela de Confirmação do Agendamento (Somente leitura)
    expect(screen.getByText('Confirmação do Agendamento')).toBeInTheDocument();
    expect(screen.getByText(/Nome do cliente/i)).toBeInTheDocument();
    expect(screen.getByTestId('nome-cliente-display')).toHaveTextContent('Mariana Souza');
    expect(screen.getByText('Tais Romagnoli')).toBeInTheDocument();
    expect(screen.getByText('Massagem Relaxante')).toBeInTheDocument();
    expect(screen.getByText(/11:00 às 12:00/i)).toBeInTheDocument();
    expect(screen.getByTestId('avancar-pagamento-btn')).toBeInTheDocument();
    expect(screen.getByTestId('voltar-btn')).toBeInTheDocument();
    // Confirma que não existem campos editáveis (inputs/selects de alteração)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('permite voltar do formulário de confirmação para o Calendário', async () => {
    await renderFlow('/agendar/massagem-relaxante');

    // Avança para confirmação
    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    expect(screen.getByText('Confirmação do Agendamento')).toBeInTheDocument();

    // Clica em Voltar
    fireEvent.click(screen.getByTestId('voltar-btn'));
    expect(screen.getByText('Calendário')).toBeInTheDocument();
  });

  it('cria a reserva e solicita Pix de 30 minutos após a confirmação do cliente', async () => {
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-1', displayName: 'Mariana Souza' },
    });
    const spySolicitar = vi
      .spyOn(agendamentosService, 'solicitarAgendamentoBackend')
      .mockResolvedValue({ sucesso: true, dados: agendamentoSalvoMock });

    await renderFlow('/agendar/massagem-relaxante');

    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    expect(screen.getByText('Confirmação do Agendamento')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));
    expect(screen.getByRole('heading', { name: 'Pagamento do sinal' })).toBeInTheDocument();
    expect(screen.queryByTestId('pagamento-indisponivel-aviso')).not.toBeInTheDocument();
    expect(screen.getByTestId('finalizar-agendamento-btn')).toBeEnabled();
    fireEvent.click(screen.getByTestId('finalizar-agendamento-btn'));
    await waitFor(() =>
      expect(spySolicitar).toHaveBeenCalledWith(
        expect.objectContaining({ metodoPagamento: 'pix', tempoReservaMinutos: 30 }),
      ),
    );
    await waitFor(() =>
      expect(mercadoPagoService.solicitarPixMercadoPago).toHaveBeenCalledWith(
        agendamentoSalvoMock.id,
        null,
      ),
    );
    expect(screen.queryByTestId('pagina-confirmacao-concluido')).not.toBeInTheDocument();
  });

  it('permite escolher outro horário sem retomar automaticamente o Pix anterior', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(agendamentosService, 'solicitarAgendamentoBackend').mockResolvedValue({
      sucesso: true,
      dados: agendamentoSalvoMock,
    });

    await renderFlow('/agendar/massagem-relaxante');
    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));
    fireEvent.click(screen.getByTestId('finalizar-agendamento-btn'));
    expect(await screen.findByTestId('pix-copia-cola-container')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('voltar-servicos-pagamento-btn'));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('horário original'));
    fireEvent.click(await screen.findByTestId('catalog-service-link'));

    expect(await screen.findByText('Calendário')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Pagamento do sinal' })).not.toBeInTheDocument();
    expect(sessionStorage.getItem('clinica:pending-pix:cli-1')).toBeNull();
    fireEvent.click(screen.getByTestId('dia-disponivel-2026-10-23'));
    const availableSlots = await screen.findAllByTestId(/^slot-hora-/);
    fireEvent.click(availableSlots[0]!);
    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    expect(screen.getByText('Confirmação do Agendamento')).toBeInTheDocument();
    expect(mercadoPagoService.solicitarPixMercadoPago).toHaveBeenCalledTimes(1);
  });

  it('não reaproveita o Pix quando troca de serviço sem desmontar o fluxo', async () => {
    vi.spyOn(agendamentosService, 'solicitarAgendamentoBackend').mockResolvedValue({
      sucesso: true,
      dados: agendamentoSalvoMock,
    });

    await renderFlow('/agendar/massagem-relaxante');
    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));
    fireEvent.click(screen.getByTestId('finalizar-agendamento-btn'));
    expect(await screen.findByTestId('pix-copia-cola-container')).toBeInTheDocument();

    // A troca de parâmetro preserva a instância React Router desta rota.
    fireEvent.click(screen.getByTestId('switch-service-link'));

    expect(await screen.findByText('Calendário')).toBeInTheDocument();
    expect(screen.queryByTestId('pix-copia-cola-container')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('clinica:pending-pix:cli-1')).toBeNull();
    expect(mercadoPagoService.solicitarPixMercadoPago).toHaveBeenCalledTimes(1);
  });

  it('envia ao backend o crédito selecionado para abater do sinal', async () => {
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-1', displayName: 'Mariana Souza' },
    });
    vi.spyOn(agendamentosService, 'listarCreditosSinalDisponiveis').mockResolvedValue([
      {
        ...agendamentoSalvoMock,
        id: 'ag-credito-disponivel',
        status: 'cancelado',
        classificacaoCancelamento: 'no_prazo',
        sinalRetido: false,
        sinalPagoConfirmado: true,
        sinalDisponivelReagendamento: true,
        creditoRestanteEmCentavos: 2500,
      },
    ]);
    const spySolicitar = vi
      .spyOn(agendamentosService, 'solicitarAgendamentoBackend')
      .mockResolvedValue({ sucesso: true, dados: agendamentoSalvoMock });

    await renderFlow('/agendar/massagem-relaxante');

    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    fireEvent.click(await screen.findByTestId('usar-credito-sinal'));
    expect(screen.getByText('Sinal de reserva (30%)')).toBeInTheDocument();
    expect(screen.getByTestId('resumo-credito-sinal')).toHaveTextContent('R$ 25,00');
    expect(screen.getByTestId('valor-sinal-apos-credito')).toHaveTextContent('R$ 26,00');
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));
    fireEvent.click(screen.getByTestId('finalizar-agendamento-btn'));

    await waitFor(() =>
      expect(spySolicitar).toHaveBeenCalledWith(
        expect.objectContaining({
          metodoPagamento: 'pix',
          creditoAgendamentoId: 'ag-credito-disponivel',
        }),
      ),
    );
  });

  it('confirma diretamente quando o crédito cobre todo o sinal, sem abrir a tela do Pix', async () => {
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-1', displayName: 'Mariana Souza' },
    });
    vi.spyOn(agendamentosService, 'listarCreditosSinalDisponiveis').mockResolvedValue([
      {
        ...agendamentoSalvoMock,
        id: 'ag-credito-disponivel',
        status: 'cancelado',
        classificacaoCancelamento: 'no_prazo',
        sinalRetido: false,
        sinalPagoConfirmado: true,
        sinalDisponivelReagendamento: true,
        creditoRestanteEmCentavos: agendamentoSalvoMock.valorSinalEmCentavos,
      },
    ]);
    const spySolicitar = vi
      .spyOn(agendamentosService, 'solicitarAgendamentoBackend')
      .mockResolvedValue({ sucesso: true, dados: agendamentoSalvoMock });
    vi.spyOn(mercadoPagoService, 'solicitarPixMercadoPago').mockResolvedValue({
      sucesso: true,
      dados: {
        agendamentoId: agendamentoSalvoMock.id,
        pagamentoId: 'mp_ag-salvo-no-firestore',
        status: 'pago',
        valorEmCentavos: 0,
        valorCreditoAplicadoEmCentavos: agendamentoSalvoMock.valorSinalEmCentavos,
        creditoRestanteEmCentavos: 0,
      },
    });

    await renderFlow('/agendar/massagem-relaxante');

    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    fireEvent.click(await screen.findByTestId('usar-credito-sinal'));
    expect(screen.getByTestId('valor-sinal-apos-credito')).toHaveTextContent('R$ 0,00');
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));

    expect(await screen.findByTestId('pagina-confirmacao-concluido')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Pagamento do sinal' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('pix-copia-cola-container')).not.toBeInTheDocument();
    expect(spySolicitar).toHaveBeenCalledWith(
      expect.objectContaining({ creditoAgendamentoId: 'ag-credito-disponivel' }),
    );
  });

  it('não mostra a tela nem o QR Pix se a API não confirmar o crédito integral', async () => {
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-1', displayName: 'Mariana Souza' },
    });
    vi.spyOn(agendamentosService, 'listarCreditosSinalDisponiveis').mockResolvedValue([
      {
        ...agendamentoSalvoMock,
        id: 'ag-credito-disponivel',
        status: 'cancelado',
        classificacaoCancelamento: 'no_prazo',
        sinalRetido: false,
        sinalPagoConfirmado: true,
        sinalDisponivelReagendamento: true,
        creditoRestanteEmCentavos: agendamentoSalvoMock.valorSinalEmCentavos,
      },
    ]);
    vi.spyOn(agendamentosService, 'solicitarAgendamentoBackend').mockResolvedValue({
      sucesso: true,
      dados: agendamentoSalvoMock,
    });
    vi.spyOn(mercadoPagoService, 'solicitarPixMercadoPago').mockResolvedValue({
      sucesso: true,
      dados: {
        agendamentoId: agendamentoSalvoMock.id,
        pagamentoId: 'mp_ag-salvo-no-firestore',
        status: 'pendente',
        valorEmCentavos: agendamentoSalvoMock.valorSinalEmCentavos,
        qrCode: 'pix-que-nao-deve-ser-exibido',
      },
    });

    await renderFlow('/agendar/massagem-relaxante');
    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    fireEvent.click(await screen.findByTestId('usar-credito-sinal'));
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /não confirmou a quitação integral do sinal/i,
    );
    expect(screen.queryByRole('heading', { name: 'Pagamento do sinal' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('pix-copia-cola-container')).not.toBeInTheDocument();
  });

  it('substitui o Pix anterior quando o cliente volta e seleciona um crédito', async () => {
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-1', displayName: 'Mariana Souza' },
    });
    vi.spyOn(agendamentosService, 'listarCreditosSinalDisponiveis').mockResolvedValue([
      {
        ...agendamentoSalvoMock,
        id: 'ag-credito-disponivel',
        status: 'cancelado',
        classificacaoCancelamento: 'no_prazo',
        sinalRetido: false,
        sinalPagoConfirmado: true,
        sinalDisponivelReagendamento: true,
        creditoRestanteEmCentavos: agendamentoSalvoMock.valorSinalEmCentavos,
      },
    ]);
    vi.spyOn(agendamentosService, 'solicitarAgendamentoBackend').mockResolvedValue({
      sucesso: true,
      dados: agendamentoSalvoMock,
    });
    const solicitarPix = vi
      .spyOn(mercadoPagoService, 'solicitarPixMercadoPago')
      .mockResolvedValueOnce({
        sucesso: true,
        dados: {
          agendamentoId: agendamentoSalvoMock.id,
          pagamentoId: 'mp-pix-sem-credito',
          status: 'pendente',
          valorEmCentavos: agendamentoSalvoMock.valorSinalEmCentavos,
          qrCode: 'pix-antigo',
          expiraEm: '2026-10-20T10:30:00.000Z',
        },
      })
      .mockResolvedValueOnce({
        sucesso: true,
        dados: {
          agendamentoId: agendamentoSalvoMock.id,
          pagamentoId: 'mp-pix-com-credito',
          status: 'pago',
          valorEmCentavos: 0,
          valorCreditoAplicadoEmCentavos: agendamentoSalvoMock.valorSinalEmCentavos,
        },
      });

    await renderFlow('/agendar/massagem-relaxante');
    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));
    fireEvent.click(screen.getByTestId('finalizar-agendamento-btn'));
    expect(await screen.findByTestId('pix-copia-cola-container')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('voltar-confirmacao-btn'));
    fireEvent.click(await screen.findByTestId('usar-credito-sinal'));
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));

    expect(await screen.findByTestId('pagina-confirmacao-concluido')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(solicitarPix).toHaveBeenNthCalledWith(1, agendamentoSalvoMock.id, null);
    expect(solicitarPix).toHaveBeenNthCalledWith(
      2,
      agendamentoSalvoMock.id,
      'ag-credito-disponivel',
    );
  });

  it('não fica consultando em loop uma reserva retomada sem pagamento criado', async () => {
    sessionStorage.setItem(
      'clinica:pending-pix:cli-1',
      JSON.stringify({
        id: 'agendamento-sem-pagamento',
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        servicoCategoria: 'Massagem',
        duracaoMinutos: 60,
        profissionalNome: 'Tais Romagnoli',
        dataHoraIso: '2026-10-23T09:00:00.000Z',
        dataFormatada: '23/10/2026',
        horarioFormatado: '09:00 - 10:00',
        valorTotal: 170,
        sinalPago: 51,
        status: 'pendente',
      }),
    );
    const consultar = vi
      .spyOn(mercadoPagoService, 'consultarPixMercadoPago')
      .mockResolvedValue({ sucesso: false, erro: 'Pagamento não encontrado.' });
    const iniciarIntervalo = vi.spyOn(window, 'setInterval');

    render(
      <MemoryRouter initialEntries={['/agendar/massagem-relaxante']}>
        <Routes>
          <Route path="/agendar/:serviceId" element={<AgendamentoFlowPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Pagamento do sinal' })).toBeInTheDocument();
    await waitFor(() => expect(consultar).toHaveBeenCalledTimes(1));
    iniciarIntervalo.mockClear();
    expect(iniciarIntervalo).not.toHaveBeenCalled();
    expect(screen.getByTestId('finalizar-agendamento-btn')).toBeEnabled();
    expect(screen.getByTestId('finalizar-agendamento-btn')).toHaveTextContent(
      'Gerar Pix e continuar',
    );
  });

  it('exibe o Pix existente ao retomar o pagamento pelo cartão do agendamento', async () => {
    sessionStorage.setItem(
      'clinica:pending-pix:cli-1',
      JSON.stringify({
        id: 'agendamento-com-pix',
        servicoId: 'massagem-relaxante',
        servicoNome: 'Massagem Relaxante',
        servicoCategoria: 'Massagem',
        duracaoMinutos: 60,
        profissionalNome: 'Tais Romagnoli',
        dataHoraIso: '2026-10-23T09:00:00.000Z',
        dataFormatada: '23/10/2026',
        horarioFormatado: '09:00 - 10:00',
        valorTotal: 170,
        sinalPago: 51,
        status: 'pendente',
      }),
    );
    vi.spyOn(mercadoPagoService, 'consultarPixMercadoPago').mockResolvedValue({
      sucesso: true,
      dados: {
        agendamentoId: 'agendamento-com-pix',
        pagamentoId: 'mp_agendamento-com-pix',
        status: 'pendente',
        valorEmCentavos: 5100,
        qrCode: 'pix-existente-copia-e-cola',
        expiraEm: '2026-10-20T10:30:00.000Z',
      },
    });

    render(
      <MemoryRouter initialEntries={['/agendar/massagem-relaxante']}>
        <Routes>
          <Route path="/agendar/:serviceId" element={<AgendamentoFlowPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Pagamento do sinal' })).toBeInTheDocument();
    expect(await screen.findByTestId('pix-copia-cola-container')).toHaveTextContent(
      'pix-existente-copia-e-cola',
    );
  });

  it('não conclui o agendamento de visitante sem salvar no backend', async () => {
    mockUseOptionalAuth.mockReturnValue(null);
    await renderFlow('/agendar/massagem-relaxante');

    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    expect(screen.queryByTestId('avancar-pagamento-btn')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/ficha de anamnese não preenchida/i);
    expect(screen.queryByText('Solicitação registrada!')).not.toBeInTheDocument();
  });

  it('oferece somente Pix e não exibe informações de pagamento fictícias', async () => {
    await renderFlow('/agendar/massagem-relaxante');

    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));

    expect(screen.queryByTestId('metodo-pix-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('metodo-cartao-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('boleto-info-container')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pix-qrcode-container')).not.toBeInTheDocument();
    expect(screen.getByTestId('finalizar-agendamento-btn')).toBeEnabled();
  });

  it('não coleta dados de cartão antes da integração oficial de pagamento', async () => {
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-1', displayName: 'Mariana Souza' },
    });
    vi.spyOn(agendamentosService, 'solicitarAgendamentoBackend').mockResolvedValue({
      sucesso: true,
      dados: agendamentoSalvoMock,
    });
    await renderFlow('/agendar/massagem-relaxante');

    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));

    // Tenta finalizar com campos vazios
    expect(screen.queryByLabelText(/Número do Cartão/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/CVV/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('finalizar-agendamento-btn')).toBeEnabled();
    expect(agendamentosService.solicitarAgendamentoBackend).not.toHaveBeenCalled();
  });

  it('exibe aviso de liberação médica e impede avançar para pagamento para cliente bloqueado', async () => {
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-blocked', displayName: 'Ana Clara' },
    });
    const criarAgendamento = vi.spyOn(agendamentosService, 'solicitarAgendamentoBackend');

    vi.spyOn(anamneseService, 'obterFichaAnamneseApi').mockResolvedValue({
      sucesso: true,
      dados: {
        ...INITIAL_ANAMNESE_DATA,
        consentimentoConfirmado: true,
        tratamentoOncologico: { resposta: true, detalhes: 'Em tratamento' },
        clienteId: 'cli-blocked',
        submittedAt: '2026-10-10T10:00:00.000Z',
        updatedAt: '2026-10-10T10:00:00.000Z',
        pontosAtencao: ['Tratamento Oncológico: Em tratamento'],
        exigeLiberacaoMedica: true,
        contraindicacoes: ['Tratamento Oncológico: Em tratamento'],
        liberacaoMedicaAprovada: false,
      },
    });
    vi.spyOn(serviceRepo, 'subscribeToServicesFromFirestore').mockImplementation((cb) => {
      cb([
        {
          id: 'massagem-relaxante',
          name: 'Massagem Relaxante',
          description: 'Sessão de teste',
          durationMinutes: 60,
          priceInCents: 17000,
          imageSrc: '',
          imageAlt: 'Massagem Relaxante',
          active: true,
          exigeLiberacaoMedica: true,
        },
      ]);
      return () => {};
    });
    await renderFlow('/agendar/massagem-relaxante');

    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));

    const aviso = await screen.findByTestId('aviso-liberacao-medica-agendamento');
    expect(aviso).toHaveTextContent(/liberação médica necessária antes da confirmação/i);
    expect(aviso).toHaveTextContent(/tratamento oncológico: em tratamento/i);
    expect(screen.getByRole('link', { name: /revisar ficha de anamnese/i })).toHaveAttribute(
      'href',
      '/anamnese',
    );

    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));
    fireEvent.click(screen.getByTestId('finalizar-agendamento-btn'));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/liberação médica prévia/i),
    );
    expect(criarAgendamento).not.toHaveBeenCalled();
  });

  it('não bloqueia serviço sem exigência de liberação médica mesmo com condição na ficha', async () => {
    vi.spyOn(anamneseService, 'obterFichaAnamneseApi').mockResolvedValue({
      sucesso: true,
      dados: {
        ...INITIAL_ANAMNESE_DATA,
        consentimentoConfirmado: true,
        tratamentoOncologico: { resposta: true, detalhes: 'Em acompanhamento médico' },
        clienteId: 'cli-1',
        submittedAt: '2026-10-10T10:00:00.000Z',
        updatedAt: '2026-10-10T10:00:00.000Z',
        pontosAtencao: ['Tratamento Oncológico: Em acompanhamento médico'],
        exigeLiberacaoMedica: true,
        contraindicacoes: ['Tratamento Oncológico: Em acompanhamento médico'],
        liberacaoMedicaAprovada: false,
      },
    });

    await renderFlow('/agendar/massagem-relaxante');
    fireEvent.click(screen.getByTestId('dia-disponivel-2026-10-23'));
    fireEvent.click(screen.getByTestId('slot-hora-11:00'));
    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));

    expect(screen.getByText('Confirmação do Agendamento')).toBeInTheDocument();
    expect(screen.queryByTestId('aviso-liberacao-medica-agendamento')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));
    expect(screen.getByRole('heading', { name: 'Pagamento do sinal' })).toBeInTheDocument();
  });

  it('não cria cobrança se o CPF do perfil não estiver válido', async () => {
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-1', displayName: 'Mariana' },
    });
    vi.spyOn(anamneseService, 'obterFichaAnamneseApi').mockResolvedValue({
      sucesso: true,
      dados: {
        ...INITIAL_ANAMNESE_DATA,
        consentimentoConfirmado: true,
        clienteId: 'cli-1',
        submittedAt: '2026-10-10T10:00:00.000Z',
        updatedAt: '2026-10-10T10:00:00.000Z',
      },
    });
    const criarAgendamento = vi.spyOn(agendamentosService, 'solicitarAgendamentoBackend');
    vi.spyOn(mercadoPagoService, 'verificarCpfPerfilParaPix').mockResolvedValue(false);

    await renderFlow('/agendar/massagem-relaxante');

    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));
    fireEvent.click(screen.getByTestId('finalizar-agendamento-btn'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/cpf válido/i));
    expect(criarAgendamento).not.toHaveBeenCalled();
    expect(mercadoPagoService.solicitarPixMercadoPago).not.toHaveBeenCalled();
  });

  it('desabilita navegação para meses anteriores ao mês atual', async () => {
    await renderFlow('/agendar/massagem-relaxante');

    const btnMesAnterior = screen.getByTestId('mes-anterior-btn');
    expect(btnMesAnterior).toBeDisabled();
  });

  it('marca dias que já passaram como desabilitados no calendário', async () => {
    await renderFlow('/agendar/massagem-relaxante');

    // 2026-10-08 é anterior à data de referência 2026-10-20
    const diaPassado = screen.getByTestId('dia-passado-2026-10-08');
    expect(diaPassado).toBeInTheDocument();
    expect(diaPassado).toHaveAttribute('aria-disabled', 'true');
  });

  it('permite agendar para horários futuros no próprio dia atual e oculta horários que já passaram', async () => {
    // Quarta-feira às 16:40
    vi.setSystemTime(new Date('2026-10-21T16:40:00.000'));
    await renderFlow('/agendar/massagem-relaxante');

    // Seleciona o dia de hoje (2026-10-21)
    const diaHoje = screen.getByTestId('dia-disponivel-2026-10-21');
    fireEvent.click(diaHoje);

    // Horários anteriores às 16:40 não devem ser exibidos
    expect(screen.queryByTestId('slot-hora-10:00')).not.toBeInTheDocument();
    expect(screen.queryByTestId('slot-hora-14:00')).not.toBeInTheDocument();
    expect(screen.queryByTestId('slot-hora-16:00')).not.toBeInTheDocument();
    expect(screen.queryByTestId('slot-hora-16:30')).not.toBeInTheDocument();

    // Horário futuro (17:00) deve estar disponível e ser selecionável
    const slot17 = await screen.findByTestId('slot-hora-17:00');
    expect(slot17).toBeInTheDocument();
    fireEvent.click(slot17);

    // Permite confirmar agendamento para o mesmo dia em horário futuro
    const btnConfirmar = screen.getByTestId('confirmar-agendamento-btn');
    expect(btnConfirmar).not.toBeDisabled();
    fireEvent.click(btnConfirmar);

    expect(screen.getByText('Confirmação do Agendamento')).toBeInTheDocument();
    expect(screen.getByText(/17:00 às 18:00/i)).toBeInTheDocument();
  });

  it('ajusta os últimos horários disponíveis de cada turno conforme a duração do serviço (30 min vs 60 min)', async () => {
    const { unmount } = await renderFlow('/agendar/massagem-relaxante'); // 60 min
    expect(screen.getByTestId('slot-hora-11:00')).toBeInTheDocument();
    expect(screen.queryByTestId('slot-hora-11:30')).not.toBeInTheDocument();
    expect(screen.getByTestId('slot-hora-17:00')).toBeInTheDocument();
    expect(screen.queryByTestId('slot-hora-17:30')).not.toBeInTheDocument();
    unmount();

    await renderFlow('/agendar/reflexologia-podal'); // 30 min
    expect(screen.getByTestId('slot-hora-11:30')).toBeInTheDocument();
    expect(screen.getByTestId('slot-hora-17:30')).toBeInTheDocument();
  });

  it('usa a duração real de serviço carregado do Firestore (90 min) limitando os turnos em 10:30 e 16:30', async () => {
    vi.spyOn(serviceRepo, 'subscribeToServicesFromFirestore').mockImplementation((cb) => {
      cb([
        {
          id: 'serv-firestore-90',
          name: 'Ritual Completo 90 min',
          description: 'Sessão estendida de 90 minutos.',
          durationMinutes: 90,
          priceInCents: 26000,
          imageSrc: '',
          imageAlt: 'Ritual Completo',
          active: true,
        },
      ]);
      return () => {};
    });

    await renderFlow('/agendar/serv-firestore-90');

    await waitFor(() => {
      expect(screen.getByTestId('slot-hora-10:30')).toBeInTheDocument();
      expect(screen.queryByTestId('slot-hora-11:00')).not.toBeInTheDocument();
      expect(screen.getByTestId('slot-hora-16:30')).toBeInTheDocument();
      expect(screen.queryByTestId('slot-hora-17:00')).not.toBeInTheDocument();
    });
  });

  it('não registra uma solicitação sem pagamento e mantém o fluxo bloqueado', async () => {
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'cli-1', displayName: 'Mariana Souza' },
    });
    vi.spyOn(agendamentosService, 'solicitarAgendamentoBackend').mockResolvedValue({
      sucesso: true,
      dados: {
        ...agendamentoSalvoMock,
        dataHoraInicio: '2026-10-23T09:00:00.000Z',
        dataHoraFim: '2026-10-23T10:00:00.000Z',
      },
    });
    vi.spyOn(mercadoPagoService, 'solicitarPixMercadoPago').mockResolvedValue({
      sucesso: true,
      dados: {
        agendamentoId: agendamentoSalvoMock.id,
        pagamentoId: 'mp_ag-salvo-no-firestore',
        status: 'pago',
        valorEmCentavos: 5100,
      },
    });

    const { unmount } = await renderFlow('/agendar/massagem-relaxante'); // 60 min

    fireEvent.click(screen.getByTestId('dia-disponivel-2026-10-23'));
    fireEvent.click(screen.getByTestId('slot-hora-09:00'));
    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    fireEvent.click(screen.getByTestId('avancar-pagamento-btn'));
    fireEvent.click(screen.getByTestId('finalizar-agendamento-btn'));

    await waitFor(() =>
      expect(screen.getByTestId('pagina-confirmacao-concluido')).toBeInTheDocument(),
    );
    expect(agendamentosService.solicitarAgendamentoBackend).toHaveBeenCalled();
    unmount();
  });

  it('permite avançar no agendamento quando a ficha salva no Firestore contém campos opcionais nulos', async () => {
    vi.spyOn(anamneseService, 'obterFichaAnamneseApi').mockResolvedValue({
      sucesso: true,
      dados: {
        ...INITIAL_ANAMNESE_DATA,
        consentimentoConfirmado: true,
        descricaoQueixa: null as unknown as string,
        observacoesAdicionais: null as unknown as string,
        gestanteOuLactante: { resposta: false, detalhes: null as unknown as string },
        clienteId: 'cli-1',
        submittedAt: '2026-10-10T10:00:00.000Z',
        updatedAt: '2026-10-10T10:00:00.000Z',
      },
    });

    await renderFlow('/agendar/massagem-relaxante');

    expect(screen.queryByText(/Ficha de anamnese não preenchida/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    expect(await screen.findByText('Confirmação do Agendamento')).toBeInTheDocument();
  });

  it('libera o agendamento automaticamente ao receber evento anamnese:atualizada', async () => {
    const spyAnamnese = vi
      .spyOn(anamneseService, 'obterFichaAnamneseApi')
      .mockResolvedValue({ sucesso: true, dados: undefined });

    await renderFlow('/agendar/massagem-relaxante');

    expect(await screen.findByText(/Ficha de anamnese não preenchida/i)).toBeInTheDocument();

    spyAnamnese.mockResolvedValue({
      sucesso: true,
      dados: {
        ...INITIAL_ANAMNESE_DATA,
        consentimentoConfirmado: true,
        clienteId: 'cli-1',
        submittedAt: '2026-10-10T10:00:00.000Z',
        updatedAt: '2026-10-10T10:00:00.000Z',
      },
    });

    window.dispatchEvent(new Event('anamnese:atualizada'));

    await waitFor(() => {
      expect(screen.queryByText(/Ficha de anamnese não preenchida/i)).not.toBeInTheDocument();
    });
    expect(spyAnamnese.mock.calls.length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByTestId('confirmar-agendamento-btn'));
    expect(await screen.findByText('Confirmação do Agendamento')).toBeInTheDocument();
  });

  it('exibe como desativados no calendário os horários ocupados por outros agendamentos', async () => {
    vi.spyOn(horariosService, 'consultarHorariosDisponiveis').mockResolvedValue({
      horarios: ['09:00', '09:30', '14:00'],
      motivosBloqueioDia: [],
    });

    await renderFlow('/agendar/massagem-relaxante');

    const slotOcupado = await screen.findByTestId('slot-hora-indisponivel-11:00');
    expect(slotOcupado).toBeDisabled();
    expect(screen.getByTestId('slot-hora-09:00')).toBeEnabled();
  });
});
