import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';

vi.mock('firebase-admin/auth', () => ({
  getAuth: vi.fn(),
}));

import { logUnhandledPaymentsApiError, reconcileProviderPayment } from './server.js';
import * as whatsappNotifications from './whatsapp-notifications.js';

describe('payments API error logging', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs the exception and route without query strings or request credentials', () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    logUnhandledPaymentsApiError(
      new Error('Missing or insufficient permissions.'),
      'GET',
      '/api/payments/booking-secret?token=private',
    );

    expect(errorLog).toHaveBeenCalledWith(
      'Erro interno não tratado na API de pagamentos.',
      expect.objectContaining({
        method: 'GET',
        route: '/api/payments/:id',
        name: 'Error',
        message: 'Missing or insufficient permissions.',
      }),
    );
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('token=private');
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('booking-secret');
  });
});

function createInMemoryFirestore(initialDocs: Record<string, Record<string, unknown>>): Firestore {
  const store = new Map<string, Record<string, unknown>>(
    Object.entries(initialDocs).map(([key, value]) => [key, { ...value }]),
  );

  const makeRef = (path: string) => ({
    path,
    get: async () => ({
      exists: store.has(path),
      data: () => store.get(path),
    }),
    update: async (patch: Record<string, unknown>) => {
      const current = store.get(path) ?? {};
      store.set(path, { ...current, ...patch });
    },
  });

  return {
    collection: (collectionName: string) => ({
      doc: (docId: string) => makeRef(`${collectionName}/${docId}`),
    }),
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
      const tx = {
        get: async (ref: ReturnType<typeof makeRef>) => ref.get(),
        update: (ref: ReturnType<typeof makeRef>, patch: Record<string, unknown>) => {
          const current = store.get(ref.path) ?? {};
          store.set(ref.path, { ...current, ...patch });
        },
      };
      return fn(tx);
    },
  } as unknown as Firestore;
}

describe('reconcileProviderPayment WhatsApp trigger', () => {
  afterEach(() => vi.restoreAllMocks());

  const providerPayment = {
    id: 999001,
    status: 'approved',
    status_detail: 'accredited',
    transaction_amount: 60,
    currency_id: 'BRL',
    external_reference: 'ag-1',
  };

  it('dispatches WhatsApp notifications only on pendente -> confirmado transition', async () => {
    const dispatchSpy = vi
      .spyOn(whatsappNotifications, 'dispatchBookingConfirmedWhatsapp')
      .mockResolvedValue({ attempted: 2, sent: 2, failed: 0 });

    const firestore = createInMemoryFirestore({
      'pagamentos/mp_ag-1': {
        id: 'mp_ag-1',
        agendamentoId: 'ag-1',
        clienteId: 'cli-1',
        metodoPagamento: 'pix',
        valorEmCentavos: 6000,
        status: 'pendente',
        mercadoPago: { idempotencyKey: 'idem-1', liveMode: false },
      },
      'agendamentos/ag-1': {
        id: 'ag-1',
        clienteId: 'cli-1',
        status: 'pendente',
        valorSinalEmCentavos: 6000,
      },
      'anamneses/cli-1': {
        exigeLiberacaoMedica: false,
      },
    });

    await reconcileProviderPayment(firestore, providerPayment, {
      whatsappWebhookUrl: 'https://hooks.exemplo.local/whatsapp',
      whatsappWebhookSecret: 'secret',
    });

    expect(dispatchSpy).toHaveBeenCalledTimes(1);

    // Duplicate webhook must not re-send notifications
    await reconcileProviderPayment(firestore, providerPayment, {
      whatsappWebhookUrl: 'https://hooks.exemplo.local/whatsapp',
      whatsappWebhookSecret: 'secret',
    });

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch WhatsApp notifications when booking remains pendente awaiting medical release', async () => {
    const dispatchSpy = vi
      .spyOn(whatsappNotifications, 'dispatchBookingConfirmedWhatsapp')
      .mockResolvedValue({ attempted: 2, sent: 2, failed: 0 });

    const firestore = createInMemoryFirestore({
      'pagamentos/mp_ag-1': {
        id: 'mp_ag-1',
        agendamentoId: 'ag-1',
        clienteId: 'cli-1',
        metodoPagamento: 'pix',
        valorEmCentavos: 6000,
        status: 'pendente',
        mercadoPago: { idempotencyKey: 'idem-1', liveMode: false },
      },
      'agendamentos/ag-1': {
        id: 'ag-1',
        clienteId: 'cli-1',
        status: 'pendente',
        exigeLiberacaoMedica: true,
      },
      'anamneses/cli-1': {
        exigeLiberacaoMedica: true,
        liberacaoMedicaAprovada: false,
      },
    });

    await reconcileProviderPayment(firestore, providerPayment, {
      whatsappWebhookUrl: 'https://hooks.exemplo.local/whatsapp',
    });

    expect(dispatchSpy).not.toHaveBeenCalled();
  });
});
