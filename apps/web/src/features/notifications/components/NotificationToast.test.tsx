import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { ClientNotification } from '@clinica/shared';
import { NotificationToast } from './NotificationToast';

const mockUseClientNotifications = vi.hoisted(() => vi.fn());

vi.mock('../notifications-store', () => ({
  useClientNotifications: (...args: unknown[]) => mockUseClientNotifications(...args),
}));

const notification: ClientNotification = {
  id: 'notification-confirmed',
  tipo: 'agendamento',
  titulo: 'Agendamento confirmado',
  mensagem: 'Sua sessão está confirmada para amanhã.',
  lida: false,
  createdAt: '2026-12-04T12:00:00.000Z',
  link: '/agendamentos',
};

describe('NotificationToast', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('mostra um aviso quando chega uma nova notificação e permite abri-la', () => {
    render(
      <MemoryRouter>
        <NotificationToast userUid="client-1" />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('notification-toast')).not.toBeInTheDocument();
    const [, onNovaNotificacao] = mockUseClientNotifications.mock.calls[0] as [
      string,
      (item: ClientNotification) => void,
    ];

    act(() => onNovaNotificacao(notification));

    expect(screen.getByRole('status')).toHaveTextContent('Agendamento confirmado');
    expect(screen.getByRole('link', { name: 'Ver notificação' })).toHaveAttribute(
      'href',
      '/agendamentos',
    );
  });

  it('fecha o aviso ao clicar em fechar e o remove automaticamente após sete segundos', () => {
    vi.useFakeTimers();
    render(
      <MemoryRouter>
        <NotificationToast userUid="client-1" />
      </MemoryRouter>,
    );
    const [, onNovaNotificacao] = mockUseClientNotifications.mock.calls[0] as [
      string,
      (item: ClientNotification) => void,
    ];

    act(() => onNovaNotificacao(notification));
    fireEvent.click(screen.getByRole('button', { name: 'Fechar notificação' }));
    expect(screen.queryByTestId('notification-toast')).not.toBeInTheDocument();

    act(() => onNovaNotificacao(notification));
    act(() => vi.advanceTimersByTime(7000));
    expect(screen.queryByTestId('notification-toast')).not.toBeInTheDocument();
  });
});
