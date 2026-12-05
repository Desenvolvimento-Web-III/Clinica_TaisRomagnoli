import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import type { Agendamento } from '@/features/agendamentos/types/agendamento';
import * as agendamentosService from '@/services/agendamentos-service';
import * as settingsService from '@/services/clinic-settings-service';
import { clinicSettingsFixture } from '@/test/fixtures';
import { AgendamentosPage } from './AgendamentosPage';

const mockUseOptionalAuth = vi.fn();

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => mockUseOptionalAuth(),
  useOptionalAuth: () => mockUseOptionalAuth(),
}));

const dataFuturaTeste = new Date();
dataFuturaTeste.setDate(dataFuturaTeste.getDate() + 5);
dataFuturaTeste.setHours(14, 0, 0, 0);
const dataSeguinteTeste = new Date(dataFuturaTeste);
dataSeguinteTeste.setDate(dataSeguinteTeste.getDate() + 1);

const agendamentosTeste: Agendamento[] = [
  {
    id: 'ag-101',
    clienteId: 'user-1',
    servicoId: 'serv-1',
    servicoNome: 'Massagem Relaxante com Óleos',
    servicoCategoria: 'Relaxamento',
    duracaoMinutos: 60,
    profissionalId: 'prof-1',
    profissionalNome: 'Tais Romagnoli',
    dataHoraIso: dataFuturaTeste.toISOString(),
    dataFormatada: 'Qui, 15 de Outubro',
    horarioFormatado: '14:00 - 15:00',
    valorTotal: 150,
    sinalPago: 45,
    status: 'confirmado',
  },
  {
    id: 'ag-102',
    clienteId: 'user-1',
    servicoId: 'serv-2',
    servicoNome: 'Drenagem Linfática Corporal',
    servicoCategoria: 'Corporal',
    duracaoMinutos: 60,
    profissionalId: 'prof-1',
    profissionalNome: 'Tais Romagnoli',
    dataHoraIso: dataSeguinteTeste.toISOString(),
    dataFormatada: 'Sex, 16 de Outubro',
    horarioFormatado: '10:00 - 11:00',
    valorTotal: 160,
    sinalPago: 48,
    status: 'pendente',
  },
];

function CurrentPathDisplay() {
  const location = useLocation();
  return <output data-testid="current-path">{location.pathname}</output>;
}

describe('AgendamentosPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockUseOptionalAuth.mockReturnValue({
      currentUser: { uid: 'user-1', displayName: 'Maria Silva' },
      isAuthReady: true,
      logout: vi.fn(),
    });
    vi.spyOn(agendamentosService, 'carregarAgendamentos').mockResolvedValue({
      agendamentos: [],
      sincronizadoComBackend: true,
    });
    vi.spyOn(agendamentosService, 'listarCreditosSinalDisponiveis').mockResolvedValue([]);
    vi.spyOn(settingsService, 'buscarConfiguracoesGerais').mockResolvedValue(clinicSettingsFixture);
    vi.spyOn(agendamentosService, 'cancelarAgendamentoBackend').mockResolvedValue({
      sucesso: true,
      dados: {
        id: 'ag-101',
        clienteId: 'user-1',
        clienteNome: 'Maria Silva',
        servicoId: 'serv-1',
        servicoNome: 'Massagem Relaxante com Óleos',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 15000,
        valorSinalEmCentavos: 4500,
        saldoRestanteEmCentavos: 10500,
        dataHoraInicio: '2026-10-15T14:00:00.000Z',
        dataHoraFim: '2026-10-15T15:00:00.000Z',
        intervaloAposMinutos: 30,
        profissionalId: 'prof-1',
        profissionalNome: 'Tais Romagnoli',
        status: 'cancelado',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: '2026-10-01T10:00:00.000Z',
        updatedAt: '2026-10-01T10:00:00.000Z',
      },
    });
  });

  const renderPage = async () => {
    render(<AgendamentosPage />, { wrapper: MemoryRouter });
    await screen.findByRole('heading', { name: 'Meus Agendamentos' });
  };

  it('exibe estado vazio e botão de login quando não há usuário autenticado', async () => {
    mockUseOptionalAuth.mockReturnValue({ currentUser: null, isAuthReady: true, logout: vi.fn() });
    await renderPage();

    expect(screen.getByTestId('empty-agendamentos-state')).toBeInTheDocument();
    expect(screen.queryByTestId('agendamentos-list')).not.toBeInTheDocument();
    expect(
      screen.getByText('Entre na sua conta para visualizar e acompanhar os seus agendamentos.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('empty-login-cta')).toBeInTheDocument();
    expect(agendamentosService.carregarAgendamentos).toHaveBeenCalledWith(null);
  });

  it('exibe estado vazio para usuário sem agendamentos retornados pelo backend', async () => {
    await renderPage();

    expect(screen.getByTestId('empty-agendamentos-state')).toBeInTheDocument();
    expect(screen.queryByTestId('agendamentos-list')).not.toBeInTheDocument();
    expect(
      screen.getByText('Não existem atendimentos nesta categoria no momento.'),
    ).toBeInTheDocument();
    expect(agendamentosService.carregarAgendamentos).toHaveBeenCalledWith('user-1');
  });

  it('renderiza e filtra os agendamentos recebidos do backend', async () => {
    vi.mocked(agendamentosService.carregarAgendamentos).mockResolvedValue({
      agendamentos: agendamentosTeste,
      sincronizadoComBackend: true,
    });
    await renderPage();

    expect(screen.getByTestId('agendamentos-list')).toBeInTheDocument();
    expect(screen.getByText('Massagem Relaxante com Óleos')).toBeInTheDocument();
    expect(screen.getByText('Drenagem Linfática Corporal')).toBeInTheDocument();
    expect(screen.getAllByText('Maria Silva')).not.toHaveLength(0);

    fireEvent.click(screen.getByTestId('tab-confirmado'));
    expect(screen.getByText('Massagem Relaxante com Óleos')).toBeInTheDocument();
    expect(screen.queryByText('Drenagem Linfática Corporal')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tab-pendente'));
    expect(screen.getByText('Drenagem Linfática Corporal')).toBeInTheDocument();
    expect(screen.queryByText('Massagem Relaxante com Óleos')).not.toBeInTheDocument();
  });

  it('usa o WhatsApp comercial configurado nos atalhos de contato', async () => {
    vi.mocked(agendamentosService.carregarAgendamentos).mockResolvedValue({
      agendamentos: agendamentosTeste,
      sincronizadoComBackend: true,
    });
    await renderPage();

    const contato = await screen.findByRole('link', {
      name: /falar no whatsapp sobre agendamento de massagem relaxante com óleos/i,
    });
    const destinoContato = contato.getAttribute('href');
    expect(destinoContato).toContain('https://wa.me/5511987654321?text=');
    expect(destinoContato).not.toContain('5511999999999');
  });

  it('mostra quanto crédito foi usado no sinal do agendamento confirmado', async () => {
    vi.mocked(agendamentosService.carregarAgendamentos).mockResolvedValue({
      agendamentos: [
        {
          ...agendamentosTeste[0]!,
          statusPagamento: 'pago',
          creditoAplicadoAoSinal: 15,
        },
      ],
      sincronizadoComBackend: true,
    });

    await renderPage();

    expect(screen.getByText('Sinal 30%:')).toBeInTheDocument();
    expect(screen.getByText('Crédito usado no sinal:')).toBeInTheDocument();
    expect(screen.getByText('R$ 15,00')).toBeInTheDocument();
  });

  it('mostra o saldo de crédito disponível sem precisar iniciar outro agendamento', async () => {
    vi.mocked(agendamentosService.listarCreditosSinalDisponiveis).mockResolvedValue([
      {
        id: 'ag-credito-1',
        clienteId: 'user-1',
        clienteNome: 'Maria Silva',
        servicoId: 'serv-1',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 15000,
        valorSinalEmCentavos: 4500,
        saldoRestanteEmCentavos: 10500,
        dataHoraInicio: dataFuturaTeste.toISOString(),
        dataHoraFim: dataSeguinteTeste.toISOString(),
        intervaloAposMinutos: 30,
        profissionalId: 'prof-1',
        profissionalNome: 'Tais Romagnoli',
        status: 'cancelado',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        sinalDisponivelReagendamento: true,
        creditoRestanteEmCentavos: 2500,
        createdAt: dataFuturaTeste.toISOString(),
        updatedAt: dataFuturaTeste.toISOString(),
      },
    ]);

    await renderPage();

    expect(screen.getByTestId('credito-disponivel-resumo')).toHaveTextContent('R$ 25,00');
    expect(screen.getByText('Crédito disponível para o próximo sinal')).toBeInTheDocument();
  });

  it('abre o pagamento do agendamento pendente e guarda a reserva para retomá-la', async () => {
    vi.mocked(agendamentosService.carregarAgendamentos).mockResolvedValue({
      agendamentos: agendamentosTeste,
      sincronizadoComBackend: true,
    });
    render(
      <MemoryRouter initialEntries={['/agendamentos']}>
        <AgendamentosPage />
        <CurrentPathDisplay />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Meus Agendamentos' });

    fireEvent.click(screen.getByTestId('pagar-sinal-button-ag-102'));

    expect(screen.getByTestId('current-path')).toHaveTextContent('/agendar/serv-2');
    expect(JSON.parse(sessionStorage.getItem('clinica:pending-pix:user-1') ?? '{}')).toMatchObject({
      id: 'ag-102',
      servicoId: 'serv-2',
    });
  });

  it('esconde o cartão de sinal pendente quando a sessão já começou', async () => {
    vi.mocked(agendamentosService.carregarAgendamentos).mockResolvedValue({
      agendamentos: [
        {
          ...agendamentosTeste[0]!,
          status: 'pendente',
          dataHoraIso: new Date(Date.now() - 1_000).toISOString(),
          reservaExpiraEm: new Date(Date.now() + 60_000).toISOString(),
        },
      ],
      sincronizadoComBackend: true,
    });

    await renderPage();

    expect(screen.queryByTestId('agendamento-card-ag-101')).not.toBeInTheDocument();
  });

  it('oculta cancelados, pagamentos expirados e atendimentos de dias anteriores', async () => {
    vi.mocked(agendamentosService.carregarAgendamentos).mockResolvedValue({
      agendamentos: [
        ...agendamentosTeste,
        { ...agendamentosTeste[0]!, id: 'ag-cancelado', status: 'cancelado' },
        {
          ...agendamentosTeste[0]!,
          id: 'ag-pagamento-expirado',
          status: 'pendente',
          statusPagamento: 'expirado',
        },
        {
          ...agendamentosTeste[0]!,
          id: 'ag-data-passada',
          dataHoraIso: '2020-01-01T14:00:00.000Z',
          status: 'concluido',
        },
      ],
      sincronizadoComBackend: true,
    });

    await renderPage();

    expect(screen.getByTestId('agendamentos-list')).toBeInTheDocument();
    expect(screen.getByText('Massagem Relaxante com Óleos')).toBeInTheDocument();
    expect(screen.getByText('Drenagem Linfática Corporal')).toBeInTheDocument();
    expect(screen.getAllByTestId(/agendamento-card-ag-/)).toHaveLength(2);
    expect(screen.queryByTestId('tab-cancelado')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('tab-todos')).getByText('2')).toBeInTheDocument();
  });

  it('abre cancelamento e envia a solicitação ao backend', async () => {
    vi.mocked(agendamentosService.carregarAgendamentos).mockResolvedValue({
      agendamentos: agendamentosTeste,
      sincronizadoComBackend: true,
    });
    await renderPage();

    fireEvent.click(screen.getAllByRole('button', { name: 'Cancelar' })[0]!);
    expect(screen.getByTestId('cancel-modal')).toBeInTheDocument();
    expect(screen.getByText('Atenção às regras de cancelamento:')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('confirm-cancel-button'));
    expect(await screen.findByTestId('toast-feedback')).toHaveTextContent(
      'Agendamento cancelado com sucesso.',
    );
    expect(screen.queryByTestId('agendamento-card-ag-101')).not.toBeInTheDocument();
    expect(agendamentosService.cancelarAgendamentoBackend).toHaveBeenCalledWith(
      expect.objectContaining({ agendamentoId: 'ag-101' }),
    );
  });

  it('leva ao catálogo ao clicar no botão de novo agendamento', async () => {
    render(
      <MemoryRouter initialEntries={['/agendamentos']}>
        <Routes>
          <Route path="/agendamentos" element={<AgendamentosPage />} />
          <Route path="/servicos" element={<p>Catálogo de serviços</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Meus Agendamentos' });
    fireEvent.click(screen.getByTestId('novo-agendamento-fab'));
    expect(await screen.findByText('Catálogo de serviços')).toBeInTheDocument();
  });

  it('exibe detalhes do agendamento selecionado', async () => {
    vi.mocked(agendamentosService.carregarAgendamentos).mockResolvedValue({
      agendamentos: agendamentosTeste,
      sincronizadoComBackend: true,
    });
    await renderPage();

    fireEvent.click(screen.getByTestId('detalhes-button-ag-101'));
    const modal = screen.getByTestId('detalhes-agendamento-modal');
    const modalScope = within(modal);
    expect(
      modalScope.getByRole('heading', { name: 'Massagem Relaxante com Óleos' }),
    ).toBeInTheDocument();
    expect(modalScope.getByText('Tais Romagnoli')).toBeInTheDocument();
    expect(modalScope.getByText('Qui, 15 de Outubro')).toBeInTheDocument();
    expect(modalScope.getByText('14:00 - 15:00')).toBeInTheDocument();
    expect(modalScope.getByText(/R\$ 45,00/)).toBeInTheDocument();
    expect(modalScope.getByText(/R\$ 105,00/)).toBeInTheDocument();
    expect(modalScope.getByTestId('modal-status-badge-ag-101')).toHaveTextContent('Confirmado');
    expect(
      modalScope.getByRole('link', { name: 'Dúvida no WhatsApp' }).getAttribute('href'),
    ).toContain('https://wa.me/5511987654321?text=');

    fireEvent.click(modalScope.getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByTestId('detalhes-agendamento-modal')).not.toBeInTheDocument();
  });
});
