import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createMercadoPagoPixPayment,
  createPixPaymentBody,
  isValidPixPayload,
  mapMercadoPagoStatus,
  verifyMercadoPagoWebhookSignature,
} from './mercado-pago.js';

describe('Mercado Pago Pix helpers', () => {
  const validPixPayload =
    '00020101021226290014br.gov.bcb.pix0107a@b.com5204000053039865802BR5908Clinic X6009Sao Paulo63048C08';
  const input = {
    bookingId: 'booking-1',
    amountInCents: 6900,
    description: 'Sinal da sessão',
    payerEmail: 'cliente@example.com',
    payerCpf: '123.456.789-09',
    expiresAt: new Date('2026-11-27T15:00:00.000Z'),
    idempotencyKey: 'idempotency-123',
    webhookUrl: 'https://apipagamento.kndevs.tech/api/webhooks/mercadopago',
  };

  it('constrói cobrança Pix com valor em reais, referência e vencimento', () => {
    expect(createPixPaymentBody(input)).toEqual({
      transaction_amount: 69,
      description: 'Sinal da sessão',
      payment_method_id: 'pix',
      external_reference: 'booking-1',
      date_of_expiration: '2026-11-27T15:00:00.000Z',
      notification_url: input.webhookUrl,
      payer: {
        email: 'cliente@example.com',
        identification: { type: 'CPF', number: '12345678909' },
      },
    });
  });

  it('envia a chave de idempotência e retorna resposta contendo Pix', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 123,
          status: 'pending',
          transaction_amount: 69,
          currency_id: 'BRL',
          point_of_interaction: { transaction_data: { qr_code: validPixPayload } },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await createMercadoPagoPixPayment(input, 'test-token', fetcher);

    expect(result.id).toBe(123);
    expect(fetcher).toHaveBeenCalledWith(
      'https://api.mercadopago.com/v1/payments',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer test-token',
          'X-Idempotency-Key': 'idempotency-123',
        }),
      }),
    );
  });

  it('valida o CRC do Pix copia e cola e rejeita o código simulado/incompleto', () => {
    expect(isValidPixPayload(validPixPayload)).toBe(true);
    expect(isValidPixPayload(`${validPixPayload.slice(0, -4)}ABCD`)).toBe(false);
    expect(isValidPixPayload('000201BR.GOV.BCB.PIX6304')).toBe(false);
  });

  it('rejeita resposta do provedor com código Pix sem CRC válido', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 123,
          status: 'pending',
          transaction_amount: 69,
          currency_id: 'BRL',
          point_of_interaction: {
            transaction_data: { qr_code: '000201BR.GOV.BCB.PIX6304ABCD' },
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(createMercadoPagoPixPayment(input, 'test-token', fetcher)).rejects.toThrow(
      'Mercado Pago retornou um código Pix inválido ou incompleto.',
    );
  });

  it('falha com mensagem sanitizada quando Mercado Pago recusa a cobrança', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('sensitive provider body', { status: 400 }));
    await expect(createMercadoPagoPixPayment(input, 'test-token', fetcher)).rejects.toThrow(
      'Mercado Pago recusou a criação da cobrança (HTTP 400).',
    );
  });

  it('valida assinatura de webhook com HMAC SHA-256', () => {
    const timestamp = '1730000000';
    const requestId = 'request-123';
    const dataId = '12345';
    const secret = 'webhook-secret';
    const manifest = `id:${dataId};request-id:${requestId};ts:${timestamp};`;
    const signature = createHmac('sha256', secret).update(manifest).digest('hex');

    expect(
      verifyMercadoPagoWebhookSignature({
        signature: `ts=${timestamp},v1=${signature}`,
        requestId,
        dataId,
        secret,
      }),
    ).toBe(true);
    expect(
      verifyMercadoPagoWebhookSignature({
        signature: `ts=${timestamp},v1=${signature}`,
        requestId,
        dataId: 'different-id',
        secret,
      }),
    ).toBe(false);
  });

  it('mapeia estados de pagamento sem considerar pendência como aprovação', () => {
    expect(mapMercadoPagoStatus('approved')).toBe('pago');
    expect(mapMercadoPagoStatus('pending')).toBe('pendente');
    expect(mapMercadoPagoStatus('rejected')).toBe('recusado');
    expect(mapMercadoPagoStatus('in_process')).toBe('em_processamento');
    expect(mapMercadoPagoStatus('authorized')).toBe('em_processamento');
    expect(mapMercadoPagoStatus('refunded')).toBe('estornado');
  });
});
