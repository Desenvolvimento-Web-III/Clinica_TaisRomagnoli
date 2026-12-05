import { mapMercadoPagoStatus } from './mercado-pago.model.js';

type JsonMap = Record<string, unknown>;

export function getExpirationTimeMillis(value: unknown): number | null {
  if (typeof value === 'string') {
    const timestamp = new Date(value).getTime();
    return Number.isNaN(timestamp) ? null : timestamp;
  }
  if (value && typeof value === 'object') {
    const timestamp = value as { toDate?: () => Date; toMillis?: () => number };
    if (typeof timestamp.toDate === 'function') return timestamp.toDate().getTime();
    if (typeof timestamp.toMillis === 'function') return timestamp.toMillis();
  }
  return null;
}

export function shouldReleaseExpiredPixReservation(input: {
  bookingStatus: unknown;
  reservaExpiraEm: unknown;
  paymentStatus: unknown;
  sinalPagoConfirmado: unknown;
  now?: number;
}): boolean {
  const expiresAt = getExpirationTimeMillis(input.reservaExpiraEm);
  return (
    input.bookingStatus === 'pendente' &&
    expiresAt !== null &&
    expiresAt <= (input.now ?? Date.now()) &&
    input.paymentStatus !== 'pago' &&
    input.sinalPagoConfirmado !== true
  );
}

export function matchesMercadoPagoPayment(
  localPayment: JsonMap,
  providerPayment: {
    id: number;
    external_reference?: string;
    transaction_amount: number;
    currency_id: string;
  },
  bookingId: string,
): boolean {
  return (
    localPayment.agendamentoId === bookingId &&
    localPayment.metodoPagamento === 'pix' &&
    (localPayment.mercadoPagoPaymentId === undefined ||
      localPayment.mercadoPagoPaymentId === String(providerPayment.id)) &&
    providerPayment.external_reference === bookingId &&
    localPayment.valorEmCentavos === Math.round(providerPayment.transaction_amount * 100) &&
    providerPayment.currency_id === 'BRL'
  );
}

export function resolvePaymentStatusAfterCreation(
  currentStatus: unknown,
  providerStatus: string,
  creationStatus: unknown = currentStatus,
): unknown {
  // A signed webhook can arrive before the payment-creation request finishes.
  // Keep the reconciled status instead of replacing it with an older API response.
  return creationStatus === 'criando' ? mapMercadoPagoStatus(providerStatus) : currentStatus;
}

export function canMarkPaymentCreationAsFailed(creationStatus: unknown): boolean {
  return creationStatus === 'criando';
}

export function asExpirationDate(value: unknown): Date | null {
  const timestamp = getExpirationTimeMillis(value);
  return timestamp === null ? null : new Date(timestamp);
}
