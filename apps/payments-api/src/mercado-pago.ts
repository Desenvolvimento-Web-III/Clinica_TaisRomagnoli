import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  mapearStatusMercadoPagoParaDominio,
  mercadoPagoStatusSchema,
  type StatusPagamentoDominio,
} from '@clinica/shared';

export interface MercadoPagoPixResponse {
  id: number;
  status: string;
  status_detail?: string;
  external_reference?: string;
  transaction_amount: number;
  currency_id: string;
  date_of_expiration?: string;
  point_of_interaction?: {
    transaction_data?: {
      qr_code?: string;
      qr_code_base64?: string;
      ticket_url?: string;
    };
  };
}

export interface CreatePixPaymentInput {
  bookingId: string;
  amountInCents: number;
  description: string;
  payerEmail: string;
  payerCpf: string;
  expiresAt: Date;
  idempotencyKey: string;
  webhookUrl: string;
}

export class MercadoPagoRequestError extends Error {
  constructor(
    readonly status: number,
    readonly providerCode: string | undefined,
    readonly requestId: string | undefined,
  ) {
    super(
      `Mercado Pago recusou a criação da cobrança (HTTP ${status}${providerCode ? `, ${providerCode}` : ''}).`,
    );
    this.name = 'MercadoPagoRequestError';
  }
}

function extractProviderErrorCode(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;

  const body = payload as { error?: unknown; cause?: unknown };
  const causes = Array.isArray(body.cause) ? body.cause : [];
  const candidate = causes
    .map((cause) => {
      if (!cause || typeof cause !== 'object' || Array.isArray(cause)) return undefined;
      return (cause as { code?: unknown }).code;
    })
    .find((code) => typeof code === 'string' || typeof code === 'number');
  const code = candidate ?? body.error;

  if (typeof code !== 'string' && typeof code !== 'number') return undefined;
  const normalized = String(code);
  return /^[A-Za-z0-9_.-]{1,80}$/.test(normalized) ? normalized : undefined;
}

/** Valida o CRC16-CCITT-FALSE (tag 63) do Pix EMV copia e cola. */
export function isValidPixPayload(payload: string): boolean {
  if (!payload.startsWith('000201') || !payload.toLowerCase().includes('br.gov.bcb.pix')) {
    return false;
  }

  const crcTagIndex = payload.lastIndexOf('6304');
  if (crcTagIndex < 0 || crcTagIndex !== payload.length - 8) return false;
  const receivedCrc = payload.slice(-4).toUpperCase();
  if (!/^[0-9A-F]{4}$/.test(receivedCrc)) return false;

  let crc = 0xffff;
  for (const byte of Buffer.from(payload.slice(0, -4), 'utf8')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
      crc &= 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0') === receivedCrc;
}

export function createPixPaymentBody(input: CreatePixPaymentInput) {
  return {
    transaction_amount: input.amountInCents / 100,
    description: input.description,
    payment_method_id: 'pix',
    external_reference: input.bookingId,
    date_of_expiration: input.expiresAt.toISOString(),
    notification_url: input.webhookUrl,
    payer: {
      email: input.payerEmail,
      identification: { type: 'CPF', number: input.payerCpf.replace(/\D/g, '') },
    },
  };
}

export async function createMercadoPagoPixPayment(
  input: CreatePixPaymentInput,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<MercadoPagoPixResponse> {
  const response = await fetcher('https://api.mercadopago.com/v1/payments', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Idempotency-Key': input.idempotencyKey,
    },
    body: JSON.stringify(createPixPaymentBody(input)),
  });

  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => undefined);
    throw new MercadoPagoRequestError(
      response.status,
      extractProviderErrorCode(payload),
      response.headers.get('x-request-id') || undefined,
    );
  }

  const payment = (await response.json()) as MercadoPagoPixResponse;
  const transactionData = payment.point_of_interaction?.transaction_data;
  if (!payment.id || !payment.status || !transactionData?.qr_code) {
    throw new Error('Mercado Pago retornou uma cobrança Pix sem os dados de pagamento esperados.');
  }
  if (!isValidPixPayload(transactionData.qr_code)) {
    throw new Error('Mercado Pago retornou um código Pix inválido ou incompleto.');
  }

  return payment;
}

export async function getMercadoPagoPayment(
  paymentId: string,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<MercadoPagoPixResponse> {
  const response = await fetcher(
    `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!response.ok) {
    throw new Error(
      `Mercado Pago não confirmou a consulta do pagamento (HTTP ${response.status}).`,
    );
  }
  return (await response.json()) as MercadoPagoPixResponse;
}

export async function cancelMercadoPagoPayment(
  paymentId: string,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<MercadoPagoPixResponse> {
  const response = await fetcher(
    `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'cancelled' }),
    },
  );
  if (!response.ok) {
    throw new Error(`Mercado Pago não confirmou o cancelamento do Pix (HTTP ${response.status}).`);
  }

  const payment = (await response.json()) as MercadoPagoPixResponse;
  if (!['cancelled', 'canceled'].includes(payment.status)) {
    throw new Error('Mercado Pago não confirmou que o Pix anterior foi cancelado.');
  }
  return payment;
}

export function verifyMercadoPagoWebhookSignature(input: {
  signature: string | undefined;
  requestId: string | undefined;
  dataId: string | undefined;
  secret: string;
  maxAgeSeconds?: number;
  nowMs?: number;
}): boolean {
  if (!input.signature || !input.requestId || !input.dataId || !input.secret) return false;

  const fields = Object.fromEntries(
    input.signature.split(',').map((part) => {
      const separator = part.indexOf('=');
      return separator < 0
        ? [part.trim(), '']
        : [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
    }),
  );
  const timestamp = fields.ts;
  const receivedSignature = fields.v1;
  if (!timestamp || !receivedSignature || !/^\d+$/.test(timestamp)) return false;

  if (typeof input.maxAgeSeconds === 'number' && input.maxAgeSeconds > 0) {
    const parsedTs = Number(timestamp);
    if (!Number.isSafeInteger(parsedTs)) return false;
    // Mercado Pago envia ts em segundos (10 dígitos) ou milissegundos (13 dígitos)
    const timestampMs = timestamp.length >= 13 ? parsedTs : parsedTs * 1000;
    const nowMs = input.nowMs ?? Date.now();
    if (Math.abs(nowMs - timestampMs) > input.maxAgeSeconds * 1000) {
      return false;
    }
  }

  const manifest = `id:${input.dataId.toLowerCase()};request-id:${input.requestId};ts:${timestamp};`;
  const expected = createHmac('sha256', input.secret).update(manifest).digest();
  let received: Buffer;
  try {
    received = Buffer.from(receivedSignature, 'hex');
  } catch {
    return false;
  }
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function mapMercadoPagoStatus(status: string): StatusPagamentoDominio {
  const normalized = status === 'canceled' ? 'cancelled' : status;
  const parsed = mercadoPagoStatusSchema.safeParse(normalized);
  return parsed.success ? mapearStatusMercadoPagoParaDominio(parsed.data) : 'pendente';
}
