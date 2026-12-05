import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import { AuthContext, type AuthContextValue } from '@/features/auth/auth-context';
import { ProtectedRoute } from './ProtectedRoute';
import { router } from './router';

function createMockAuthContext(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
    currentUser: null,
    isAuthReady: true,
    isAdmin: false,
    role: null,
    logout: vi.fn(),
    ...overrides,
  };
}

function LoginLocationTracker() {
  const location = useLocation();
  const state = location.state as { from?: { pathname?: string } } | undefined;
  return (
    <div>
      <h1>Tela de Login</h1>
      <p data-testid="current-path">{location.pathname}</p>
      <p data-testid="from-path">{state?.from?.pathname ?? 'none'}</p>
    </div>
  );
}

describe('Proteção de login nas rotas de agendamento', () => {
  it('configura ProtectedRoute nas rotas /agendar, /agendar/:serviceId e /agendamentos/reagendar', () => {
    const protectedPaths = [
      '/agendar/:serviceId',
      '/agendar',
      '/agendamentos/reagendar/:id',
      '/agendamentos/reagendar',
    ];

    for (const path of protectedPaths) {
      const route = router.routes.find((item) => item.path === path);
      expect(route, `Rota ${path} deve existir no router`).toBeDefined();
      expect((route?.element as { type?: unknown } | undefined)?.type).toBe(ProtectedRoute);
    }
  });

  it('impede visitante não autenticado de acessar /agendar/:serviceId e redireciona para /login', async () => {
    const authValue = createMockAuthContext({ currentUser: null, isAuthReady: true });

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/agendar/massagem-relaxante']}>
          <Routes>
            <Route
              path="/agendar/:serviceId"
              element={
                <ProtectedRoute>
                  <p>Fluxo de Agendamento e Pagamento</p>
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<LoginLocationTracker />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    expect(await screen.findByRole('heading', { name: 'Tela de Login' })).toBeInTheDocument();
    expect(screen.queryByText('Fluxo de Agendamento e Pagamento')).not.toBeInTheDocument();
    expect(screen.getByTestId('current-path')).toHaveTextContent('/login');
    expect(screen.getByTestId('from-path')).toHaveTextContent('/agendar/massagem-relaxante');
  });

  it('impede visitante não autenticado de acessar /agendamentos/reagendar/:id e preserva a origem', async () => {
    const authValue = createMockAuthContext({ currentUser: null, isAuthReady: true });

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/agendamentos/reagendar/ag-123']}>
          <Routes>
            <Route
              path="/agendamentos/reagendar/:id"
              element={
                <ProtectedRoute>
                  <p>Fluxo de Reagendamento</p>
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<LoginLocationTracker />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    expect(await screen.findByRole('heading', { name: 'Tela de Login' })).toBeInTheDocument();
    expect(screen.queryByText('Fluxo de Reagendamento')).not.toBeInTheDocument();
    expect(screen.getByTestId('from-path')).toHaveTextContent('/agendamentos/reagendar/ag-123');
  });

  it('permite que usuário autenticado acesse /agendar/:serviceId normalmente', async () => {
    const mockUser = {
      uid: 'cli-1',
      email: 'cliente@exemplo.com',
      displayName: 'Cliente Teste',
    } as User;

    const authValue = createMockAuthContext({
      currentUser: mockUser,
      isAuthReady: true,
      role: 'cliente',
    });

    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/agendar/massagem-relaxante']}>
          <Routes>
            <Route
              path="/agendar/:serviceId"
              element={
                <ProtectedRoute>
                  <p>Fluxo de Agendamento Liberado</p>
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<LoginLocationTracker />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    expect(await screen.findByText('Fluxo de Agendamento Liberado')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Tela de Login' })).not.toBeInTheDocument();
  });
});
