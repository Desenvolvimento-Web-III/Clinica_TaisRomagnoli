import { describe, expect, it } from 'vitest';
import type { Agendamento } from '@/features/agendamentos/types/agendamento';
import {
  clearPendingPixBooking,
  consumePendingPixBookingRestoreSkip,
  readPendingPixBooking,
  savePendingPixBooking,
  skipPendingPixBookingRestoreOnce,
} from './pending-pix-booking';

const booking: Agendamento = {
  id: 'booking-1',
  clienteId: 'client-secret-id',
  servicoId: 'massage',
  servicoNome: 'Massagem Relaxante',
  servicoCategoria: 'Massagem',
  duracaoMinutos: 60,
  profissionalNome: 'Tais Romagnoli',
  dataHoraIso: '2026-12-01T13:00:00.000Z',
  dataFormatada: '01/12/2026',
  horarioFormatado: '10:00 - 11:00',
  valorTotal: 170,
  sinalPago: 51,
  status: 'pendente',
};

describe('recuperação local da tentativa de Pix', () => {
  it('persiste somente o resumo necessário para retomar a tela, sem dados do cliente', () => {
    const storage = window.sessionStorage;
    savePendingPixBooking(storage, 'client-1', booking);

    const saved = storage.getItem('clinica:pending-pix:client-1');
    expect(saved).not.toContain('clienteId');
    expect(readPendingPixBooking(storage, 'client-1')).toMatchObject({
      id: 'booking-1',
      servicoId: 'massage',
      dataHoraIso: booking.dataHoraIso,
    });
    expect(readPendingPixBooking(storage, 'another-client')).toBeNull();
  });

  it('ignora dados corrompidos e remove o resumo após a confirmação', () => {
    const storage = window.sessionStorage;
    storage.setItem('clinica:pending-pix:client-1', '{invalid');
    expect(readPendingPixBooking(storage, 'client-1')).toBeNull();

    savePendingPixBooking(storage, 'client-1', booking);
    clearPendingPixBooking(storage, 'client-1');
    expect(readPendingPixBooking(storage, 'client-1')).toBeNull();
  });

  it('pula a retomada do Pix apenas na próxima entrada após escolher outro horário', () => {
    const storage = window.sessionStorage;
    savePendingPixBooking(storage, 'client-1', booking);
    skipPendingPixBookingRestoreOnce(storage, 'client-1');

    expect(consumePendingPixBookingRestoreSkip(storage, 'client-1')).toBe(true);
    expect(consumePendingPixBookingRestoreSkip(storage, 'client-1')).toBe(false);
    expect(readPendingPixBooking(storage, 'client-1')).toMatchObject({ id: booking.id });
  });
});
