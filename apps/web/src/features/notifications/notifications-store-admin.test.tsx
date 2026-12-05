import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/features/auth/auth-context';
import * as service from '@/services/notificacoes-service';
import { useClientNotifications } from './notifications-store';

vi.mock('@/services/anamnese-service', () => ({
  obterFichaAnamneseApi: vi.fn().mockResolvedValue({ sucesso: false }),
}));
vi.mock('@/services/notificacoes-service', () => ({
  buscarNotificacoesRemotas: vi.fn(async (uid: string) =>
    uid === 'admin'
      ? [{ id: 'doc-1', titulo: 'Documento recebido', lida: false, createdAt: '2026-12-05' }]
      : [],
  ),
  marcarNotificacaoLidaBackend: vi.fn().mockResolvedValue({ sucesso: true }),
  mesclarNotificacoes: (a: unknown[], b: unknown[]) => [...a, ...b],
  ouvirNotificacoesClienteEmTempoReal: vi.fn(() => () => {}),
}));

function comPerfil(isAdmin: boolean) {
  const value = { currentUser: null, isAuthReady: true, isAdmin } as AuthContextValue;
  return ({ children }: { children: ReactNode }) => (
    <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
  );
}

describe('notificações da clínica', () => {
  it('mostra a caixa da clínica à administradora e marca como lida nela', async () => {
    const { result } = renderHook(() => useClientNotifications('uid-admin'), {
      wrapper: comPerfil(true),
    });
    await waitFor(() =>
      expect(result.current.notifications.some((n) => n.id === 'doc-1')).toBe(true),
    );
    result.current.markAsRead('doc-1');
    expect(service.marcarNotificacaoLidaBackend).toHaveBeenCalledWith('doc-1', 'admin');
  });

  it('não consulta a caixa da clínica para clientes', () => {
    vi.mocked(service.buscarNotificacoesRemotas).mockClear();
    renderHook(() => useClientNotifications('uid-cliente'), { wrapper: comPerfil(false) });
    expect(service.buscarNotificacoesRemotas).not.toHaveBeenCalledWith('admin');
  });
});
