import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { MercadoPagoPixResponse } from '../models/mercado-pago.model.js';
import { InMemoryWebhookEventStore } from '../models/webhook-event.model.js';
import {
  construirChaveIdempotenciaWebhook,
  processarWebhookMercadoPago,
} from './webhook.service.js';

const WEBHOOK_SECRET = 'segredo-webhook-teste';
const FIXED_NOW_MS = 1_764_888_000_000; // 2025-12-04T22:40:00.000Z
const VALID_TS = String(Math.floor(FIXED_NOW_MS / 1000));

function signWebhook(dataId: string, requestId: string, ts = VALID_TS, secret = WEBHOOK_SECRET) {
  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const v1 = createHmac('sha256', secret).update(manifest).digest('hex');
  return `ts=${ts},v1=${v1}`;
}

function makePaymentResponse(
  overrides: Partial<MercadoPagoPixResponse> = {},
): MercadoPagoPixResponse {
  return {
    id: 987654321,
    status: 'approved',
    status_detail: 'accredited',
    external_reference: 'ag-100',
    transaction_amount: 54,
    currency_id: 'BRL',
    ...overrides,
  };
}

describe('processarWebhookMercadoPago (assinatura e idempotência)', () => {
  it('rejeita com 401 quando a assinatura HMAC está ausente ou inválida e registra auditoria', async () => {
    const store = new InMemoryWebhookEventStore();
    const fetchPayment = vi.fn();
    const reconcilePayment = vi.fn();

    const resultado = await processarWebhookMercadoPago({
      body: { id: 'evt-1', type: 'payment', action: 'payment.updated', data: { id: '987654321' } },
      url: new URL('https://apipagamento.kndevs.tech/api/webhooks/mercadopago?data.id=987654321'),
      signature:
        'ts=1764888000,v1=0000000000000000000000000000000000000000000000000000000000000000',
      requestId: 'req-invalido-1',
      webhookSecret: WEBHOOK_SECRET,
      nowMs: FIXED_NOW_MS,
      eventStore: store,
      fetchPayment,
      reconcilePayment,
    });

    expect(resultado.statusCode).toBe(401);
    expect(fetchPayment).not.toHaveBeenCalled();
    expect(reconcilePayment).not.toHaveBeenCalled();
    expect(store.eventos.get('mp_invalid_req-invalido-1')?.assinaturaValida).toBe(false);
  });

  it('rejeita com 401 assinatura com timestamp expirado (proteção anti-replay)', async () => {
    const store = new InMemoryWebhookEventStore();
    const expiredTs = String(Math.floor(FIXED_NOW_MS / 1000) - 600); // 10 min atrás (> 5 min)
    const fetchPayment = vi.fn();

    const resultado = await processarWebhookMercadoPago({
      body: {
        id: 'evt-old',
        type: 'payment',
        action: 'payment.updated',
        data: { id: '987654321' },
      },
      url: new URL('https://apipagamento.kndevs.tech/api/webhooks/mercadopago?data.id=987654321'),
      signature: signWebhook('987654321', 'req-old', expiredTs),
      requestId: 'req-old',
      webhookSecret: WEBHOOK_SECRET,
      maxAgeSeconds: 300,
      nowMs: FIXED_NOW_MS,
      eventStore: store,
      fetchPayment,
      reconcilePayment: vi.fn(),
    });

    expect(resultado.statusCode).toBe(401);
    expect(fetchPayment).not.toHaveBeenCalled();
  });

  it('confirma pagamento com assinatura válida, consulta MP e marca evento como processado', async () => {
    const store = new InMemoryWebhookEventStore();
    const providerPayment = makePaymentResponse();
    const fetchPayment = vi.fn().mockResolvedValue(providerPayment);
    const reconcilePayment = vi.fn().mockResolvedValue(undefined);

    const resultado = await processarWebhookMercadoPago({
      body: {
        id: '123456',
        live_mode: true,
        type: 'payment',
        date_created: '2026-12-04T22:40:00Z',
        action: 'payment.updated',
        data: { id: '987654321' },
      },
      url: new URL('https://apipagamento.kndevs.tech/api/webhooks/mercadopago?data.id=987654321'),
      signature: signWebhook('987654321', 'req-ok-1'),
      requestId: 'req-ok-1',
      webhookSecret: WEBHOOK_SECRET,
      nowMs: FIXED_NOW_MS,
      eventStore: store,
      fetchPayment,
      reconcilePayment,
    });

    expect(resultado).toEqual({ statusCode: 200, body: { ok: true } });
    expect(fetchPayment).toHaveBeenCalledWith('987654321');
    expect(reconcilePayment).toHaveBeenCalledWith(providerPayment);

    const salvo = store.eventos.get(construirChaveIdempotenciaWebhook({ mpEventId: '123456' }));
    expect(salvo?.statusProcessamento).toBe('processado');
    expect(salvo?.agendamentoId).toBe('ag-100');
    expect(salvo?.pagamentoId).toBe('mp_ag-100');
  });

  it('garante idempotência ao reenviar o mesmo evento sem reconsultar o Mercado Pago', async () => {
    const store = new InMemoryWebhookEventStore();
    const fetchPayment = vi.fn().mockResolvedValue(makePaymentResponse());
    const reconcilePayment = vi.fn().mockResolvedValue(undefined);
    const params = {
      body: {
        id: 'evt-duplicado-77',
        live_mode: true,
        type: 'payment',
        date_created: '2026-12-04T22:40:00Z',
        action: 'payment.updated',
        data: { id: '987654321' },
      },
      url: new URL('https://apipagamento.kndevs.tech/api/webhooks/mercadopago?data.id=987654321'),
      signature: signWebhook('987654321', 'req-dup-1'),
      requestId: 'req-dup-1',
      webhookSecret: WEBHOOK_SECRET,
      nowMs: FIXED_NOW_MS,
      eventStore: store,
      fetchPayment,
      reconcilePayment,
    };

    const primeira = await processarWebhookMercadoPago(params);
    const segunda = await processarWebhookMercadoPago(params);

    expect(primeira).toEqual({ statusCode: 200, body: { ok: true } });
    expect(segunda).toEqual({ statusCode: 200, body: { ok: true, idempotente: true } });
    expect(fetchPayment).toHaveBeenCalledTimes(1);
    expect(reconcilePayment).toHaveBeenCalledTimes(1);
  });

  it('permite reprocessamento seguro (retry) se a primeira tentativa terminou em erro', async () => {
    const store = new InMemoryWebhookEventStore();
    const fetchPayment = vi
      .fn()
      .mockRejectedValueOnce(new Error('Falha temporária no Mercado Pago'))
      .mockResolvedValueOnce(makePaymentResponse());
    const reconcilePayment = vi.fn().mockResolvedValue(undefined);
    const params = {
      body: {
        id: 'evt-retry-99',
        live_mode: true,
        type: 'payment',
        date_created: '2026-12-04T22:40:00Z',
        action: 'payment.updated',
        data: { id: '987654321' },
      },
      url: new URL('https://apipagamento.kndevs.tech/api/webhooks/mercadopago?data.id=987654321'),
      signature: signWebhook('987654321', 'req-retry-1'),
      requestId: 'req-retry-1',
      webhookSecret: WEBHOOK_SECRET,
      nowMs: FIXED_NOW_MS,
      eventStore: store,
      fetchPayment,
      reconcilePayment,
    };

    await expect(processarWebhookMercadoPago(params)).rejects.toThrow(
      'Falha temporária no Mercado Pago',
    );
    expect(
      store.eventos.get(construirChaveIdempotenciaWebhook({ mpEventId: 'evt-retry-99' }))
        ?.statusProcessamento,
    ).toBe('erro');

    const retry = await processarWebhookMercadoPago(params);
    expect(retry).toEqual({ statusCode: 200, body: { ok: true } });
    expect(fetchPayment).toHaveBeenCalledTimes(2);
    expect(reconcilePayment).toHaveBeenCalledTimes(1);
    expect(
      store.eventos.get(construirChaveIdempotenciaWebhook({ mpEventId: 'evt-retry-99' }))
        ?.statusProcessamento,
    ).toBe('processado');
  });

  it('marca eventos não-payment como ignorados e responde 200 sem consultar pagamentos', async () => {
    const store = new InMemoryWebhookEventStore();
    const fetchPayment = vi.fn();

    const resultado = await processarWebhookMercadoPago({
      body: {
        id: 'evt-merchant-1',
        live_mode: true,
        type: 'merchant_order',
        date_created: '2026-12-04T22:40:00Z',
        action: 'order.updated',
        data: { id: '555' },
      },
      url: new URL('https://apipagamento.kndevs.tech/api/webhooks/mercadopago?data.id=555'),
      signature: signWebhook('555', 'req-order-1'),
      requestId: 'req-order-1',
      webhookSecret: WEBHOOK_SECRET,
      nowMs: FIXED_NOW_MS,
      eventStore: store,
      fetchPayment,
      reconcilePayment: vi.fn(),
    });

    expect(resultado).toEqual({ statusCode: 200, body: { ok: true, ignorado: true } });
    expect(fetchPayment).not.toHaveBeenCalled();
    expect(
      store.eventos.get(construirChaveIdempotenciaWebhook({ mpEventId: 'evt-merchant-1' }))
        ?.statusProcessamento,
    ).toBe('ignorado');
  });
});
