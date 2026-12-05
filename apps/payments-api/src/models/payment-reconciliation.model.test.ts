import { describe, expect, it } from 'vitest';
import {
  canMarkPaymentCreationAsFailed,
  getExpirationTimeMillis,
  matchesMercadoPagoPayment,
  resolvePaymentStatusAfterCreation,
  shouldReleaseExpiredPixReservation,
} from './payment-reconciliation.model.js';

describe('conciliação idempotente de pagamentos', () => {
  const localPayment = {
    agendamentoId: 'booking-1',
    metodoPagamento: 'pix',
    valorEmCentavos: 6900,
  };
  const providerPayment = {
    id: 123,
    external_reference: 'booking-1',
    transaction_amount: 69,
    currency_id: 'BRL',
  };

  it('aceita webhook recebido antes da gravação do ID do provedor', () => {
    expect(matchesMercadoPagoPayment(localPayment, providerPayment, 'booking-1')).toBe(true);
  });

  it('não vincula outro pagamento nem aceita divergência de valor ou moeda', () => {
    expect(
      matchesMercadoPagoPayment(
        { ...localPayment, mercadoPagoPaymentId: 'outro-id' },
        providerPayment,
        'booking-1',
      ),
    ).toBe(false);
    expect(
      matchesMercadoPagoPayment(
        localPayment,
        { ...providerPayment, transaction_amount: 70 },
        'booking-1',
      ),
    ).toBe(false);
    expect(
      matchesMercadoPagoPayment(
        localPayment,
        { ...providerPayment, currency_id: 'USD' },
        'booking-1',
      ),
    ).toBe(false);
  });

  it('preserva o status conciliado se a resposta antiga de criação chegar depois', () => {
    expect(resolvePaymentStatusAfterCreation('pago', 'pending')).toBe('pago');
    expect(resolvePaymentStatusAfterCreation('criando', 'pending')).toBe('pendente');
  });

  it('não transforma pagamento já conciliado em erro por falha tardia da criação', () => {
    expect(canMarkPaymentCreationAsFailed('criando')).toBe(true);
    expect(canMarkPaymentCreationAsFailed('pago')).toBe(false);
    expect(canMarkPaymentCreationAsFailed('revisao_necessaria')).toBe(false);
  });

  it('converte vencimento ISO ou Timestamp do Firestore em instante', () => {
    expect(getExpirationTimeMillis('2026-11-30T12:00:00.000Z')).toBe(
      new Date('2026-11-30T12:00:00.000Z').getTime(),
    );
    expect(getExpirationTimeMillis({ toMillis: () => 1234 })).toBe(1234);
    expect(getExpirationTimeMillis('data-inválida')).toBeNull();
  });

  it('só libera reserva pendente vencida quando não há sinal pago', () => {
    const expiredReservation = {
      bookingStatus: 'pendente',
      reservaExpiraEm: { toMillis: () => 900 },
      paymentStatus: 'pendente',
      sinalPagoConfirmado: false,
      now: 1000,
    };
    expect(shouldReleaseExpiredPixReservation(expiredReservation)).toBe(true);
    expect(
      shouldReleaseExpiredPixReservation({ ...expiredReservation, paymentStatus: 'pago' }),
    ).toBe(false);
    expect(
      shouldReleaseExpiredPixReservation({ ...expiredReservation, bookingStatus: 'confirmado' }),
    ).toBe(false);
  });
});
