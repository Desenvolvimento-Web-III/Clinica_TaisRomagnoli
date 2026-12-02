import { describe, expect, it } from 'vitest';
import { getBookingAfterApprovedSignal } from './booking-settlement.js';

describe('liquidação do sinal no agendamento', () => {
  it('confirma após pagamento aprovado quando não há liberação médica pendente', () => {
    expect(getBookingAfterApprovedSignal({ status: 'pendente' }, undefined)).toEqual({
      sinalPagoConfirmado: true,
      status: 'confirmado',
    });
  });

  it('registra o pagamento mas mantém o agendamento pendente até liberação médica', () => {
    expect(
      getBookingAfterApprovedSignal(
        { status: 'pendente' },
        { exigeLiberacaoMedica: true, liberacaoMedicaAprovada: false },
      ),
    ).toEqual({ sinalPagoConfirmado: true, aguardandoLiberacaoMedica: true });
  });

  it('confirma se a liberação já foi aprovada antes do webhook do pagamento', () => {
    expect(
      getBookingAfterApprovedSignal(
        { status: 'pendente' },
        { exigeLiberacaoMedica: true, liberacaoMedicaAprovada: true },
      ),
    ).toEqual({
      sinalPagoConfirmado: true,
      status: 'confirmado',
      aguardandoLiberacaoMedica: false,
    });
  });

  it('não altera agendamento cancelado ou já confirmado', () => {
    expect(getBookingAfterApprovedSignal({ status: 'cancelado' }, undefined)).toBeNull();
    expect(getBookingAfterApprovedSignal({ status: 'confirmado' }, undefined)).toBeNull();
  });
});
