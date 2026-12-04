import { describe, expect, it } from 'vitest';
import { getPendingPaymentDeadline, isPendingPaymentExpired } from './pending-payment-deadline';

const startsAt = '2026-12-04T15:30:00.000Z';

describe('prazo do cartão de pagamento pendente', () => {
  it('usa o início do agendamento quando ele acontece antes do vencimento do Pix', () => {
    expect(
      getPendingPaymentDeadline({
        status: 'pendente',
        statusPagamento: 'pendente',
        dataHoraIso: startsAt,
        reservaExpiraEm: '2026-12-04T15:50:00.000Z',
      }),
    ).toBe(Date.parse(startsAt));
  });

  it('usa o vencimento do Pix quando ele acontece antes do início do agendamento', () => {
    expect(
      getPendingPaymentDeadline({
        status: 'pendente',
        statusPagamento: 'pendente',
        dataHoraIso: startsAt,
        reservaExpiraEm: '2026-12-04T15:20:00.000Z',
      }),
    ).toBe(Date.parse('2026-12-04T15:20:00.000Z'));
  });

  it('usa o início do agendamento como prazo quando ainda não há cobrança Pix', () => {
    expect(getPendingPaymentDeadline({ status: 'pendente', dataHoraIso: startsAt })).toBe(
      Date.parse(startsAt),
    );
  });

  it('considera o cartão expirado exatamente no prazo e mantém um pagamento confirmado', () => {
    const booking = {
      status: 'pendente',
      statusPagamento: 'pendente',
      dataHoraIso: startsAt,
      reservaExpiraEm: '2026-12-04T15:20:00.000Z',
    } as const;

    expect(isPendingPaymentExpired(booking, Date.parse('2026-12-04T15:19:59.000Z'))).toBe(false);
    expect(isPendingPaymentExpired(booking, Date.parse('2026-12-04T15:20:00.000Z'))).toBe(true);
    expect(
      isPendingPaymentExpired({ ...booking, statusPagamento: 'pago' }, Date.parse(startsAt)),
    ).toBe(false);
  });
});
