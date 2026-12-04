import type { Agendamento } from '../types/agendamento';

type PendingPaymentBooking = Pick<
  Agendamento,
  'status' | 'statusPagamento' | 'dataHoraIso' | 'reservaExpiraEm'
>;

/** Retorna o prazo que vencer primeiro: fim da reserva Pix ou início do atendimento. */
export function getPendingPaymentDeadline(booking: PendingPaymentBooking): number | null {
  if (booking.status !== 'pendente' || booking.statusPagamento === 'pago') return null;

  const appointmentStart = Date.parse(booking.dataHoraIso);
  if (!Number.isFinite(appointmentStart)) return null;

  const reservationExpiration = booking.reservaExpiraEm
    ? Date.parse(booking.reservaExpiraEm)
    : Number.NaN;

  return Number.isFinite(reservationExpiration)
    ? Math.min(reservationExpiration, appointmentStart)
    : appointmentStart;
}

export function isPendingPaymentExpired(booking: PendingPaymentBooking, now = Date.now()): boolean {
  const deadline = getPendingPaymentDeadline(booking);
  return deadline !== null && deadline <= now;
}
