import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ClientNotification } from '@clinica/shared';
import { useClientNotifications } from '../notifications-store';

const TOAST_DURATION_MS = 7000;

export function NotificationToast({ userUid }: Readonly<{ userUid?: string | null }>) {
  const [notification, setNotification] = useState<ClientNotification | null>(null);
  const showNotification = useCallback((item: ClientNotification) => {
    setNotification(item);
  }, []);

  useClientNotifications(userUid, showNotification);

  useEffect(() => {
    if (!notification) return;
    const timeout = window.setTimeout(() => setNotification(null), TOAST_DURATION_MS);
    return () => window.clearTimeout(timeout);
  }, [notification]);

  if (!notification) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="notification-toast"
      className="fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))] left-4 right-4 z-[60] rounded-2xl border border-[var(--color-border-default)] bg-white p-4 text-[var(--color-text-primary)] shadow-[var(--shadow-elevated)] md:bottom-5 md:left-auto md:right-5 md:w-full md:max-w-sm"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--color-brand-soft)] text-[var(--color-brand-deep)]"
        >
          ✓
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold">{notification.titulo}</p>
          <p className="mt-1 line-clamp-3 text-sm text-[var(--color-text-secondary)]">
            {notification.mensagem}
          </p>
          <Link
            to={notification.link || '/notificacoes'}
            onClick={() => setNotification(null)}
            className="mt-3 inline-flex min-h-8 items-center text-sm font-semibold text-[var(--color-brand-deep)] hover:underline"
          >
            Ver notificação
          </Link>
        </div>
        <button
          type="button"
          aria-label="Fechar notificação"
          onClick={() => setNotification(null)}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-canvas-neutral)]"
        >
          ×
        </button>
      </div>
    </div>
  );
}
