import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPaymentsApi,
  getCreditSourceFieldUpdate,
  logUnhandledPaymentsApiError,
} from './server.js';
import { InMemoryWebhookEventStore } from './models/webhook-event.model.js';

describe('payment credit source field updates', () => {
  it('omits delete sentinels when creating a payment without applied credit', () => {
    expect(getCreditSourceFieldUpdate(0, null, false)).toEqual({});
  });

  it('removes an old credit source only when merging an existing payment', () => {
    expect(getCreditSourceFieldUpdate(0, null, true)).toHaveProperty('creditoAgendamentoOrigemId');
  });

  it('stores the source appointment when credit was applied', () => {
    expect(getCreditSourceFieldUpdate(150, 'booking-source', false)).toEqual({
      creditoAgendamentoOrigemId: 'booking-source',
    });
  });
});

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

describe('POST /api/webhooks/mercadopago', () => {
  let server: ReturnType<typeof createPaymentsApi> | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server?.listening) {
      await new Promise<void>((resolve, reject) =>
        server?.close((err) => (err ? reject(err) : resolve())),
      );
    }
    server = undefined;
  });

  async function startTestServer(deps: Parameters<typeof createPaymentsApi>[2]) {
    server = createPaymentsApi(
      {
        port: 0,
        accessToken: 'test-token',
        webhookSecret: 'test-webhook-secret',
        webhookUrl: 'https://apipagamento.kndevs.tech/api/webhooks/mercadopago',
        allowedOrigins: new Set(['https://clinica.kndevs.tech']),
      },
      {} as Firestore,
      deps,
    );
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
  }

  it('retorna 400 para JSON malformado', async () => {
    const baseUrl = await startTestServer({
      webhookEventStore: new InMemoryWebhookEventStore(),
      fetchProviderPayment: vi.fn(),
      reconcilePayment: vi.fn(),
    });

    const res = await fetch(`${baseUrl}/api/webhooks/mercadopago`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{json-invalido',
    });

    expect(res.status).toBe(400);
  });

  it('retorna 401 para assinatura inválida e 200 idempotente para webhook válido duplicado', async () => {
    const store = new InMemoryWebhookEventStore();
    const fetchProviderPayment = vi.fn().mockResolvedValue({
      id: 555666,
      status: 'approved',
      external_reference: 'ag-http-1',
      transaction_amount: 54,
    });
    const reconcilePayment = vi.fn().mockResolvedValue(undefined);
    const baseUrl = await startTestServer({
      webhookEventStore: store,
      fetchProviderPayment,
      reconcilePayment,
    });

    const invalidRes = await fetch(`${baseUrl}/api/webhooks/mercadopago?data.id=555666`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-request-id': 'req-http-invalid',
        'x-signature': 'ts=1700000000,v1=deadbeef',
      },
      body: JSON.stringify({ id: 'evt-http-inv', type: 'payment', data: { id: '555666' } }),
    });
    expect(invalidRes.status).toBe(401);

    const ts = String(Math.floor(Date.now() / 1000));
    const requestId = 'req-http-valid-1';
    const manifest = `id:555666;request-id:${requestId};ts:${ts};`;
    const v1 = createHmac('sha256', 'test-webhook-secret').update(manifest).digest('hex');
    const payload = JSON.stringify({
      id: 'evt-http-valid-1',
      live_mode: false,
      type: 'payment',
      date_created: new Date().toISOString(),
      action: 'payment.updated',
      data: { id: '555666' },
    });

    const first = await fetch(`${baseUrl}/api/webhooks/mercadopago?data.id=555666`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-request-id': requestId,
        'x-signature': `ts=${ts},v1=${v1}`,
      },
      body: payload,
    });
    const second = await fetch(`${baseUrl}/api/webhooks/mercadopago?data.id=555666`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-request-id': requestId,
        'x-signature': `ts=${ts},v1=${v1}`,
      },
      body: payload,
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, idempotente: true });
    expect(fetchProviderPayment).toHaveBeenCalledTimes(1);
    expect(reconcilePayment).toHaveBeenCalledTimes(1);
  });
});
