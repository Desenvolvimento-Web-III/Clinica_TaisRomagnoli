import { describe, expect, it } from 'vitest';
import { getBookingAfterApprovedSignal } from './booking-settlement.model.js';

describe('liquidação do sinal no agendamento', () => {
  it('confirma após pagamento aprovado quando não há liberação médica pendente', () => {
    expect(
      getBookingAfterApprovedSignal({ status: 'pendente', valorSinalEmCentavos: 150 }, undefined),
    ).toEqual({
      sinalPagoConfirmado: true,
      statusPagamento: 'pago',
      valorSinalPagoEmCentavos: 150,
      status: 'confirmado',
    });
  });

  it('registra o pagamento mas mantém o agendamento pendente até liberação médica', () => {
    expect(
      getBookingAfterApprovedSignal(
        { status: 'pendente', valorSinalEmCentavos: 150 },
        { exigeLiberacaoMedica: true, liberacaoMedicaAprovada: false },
      ),
    ).toEqual({
      sinalPagoConfirmado: true,
      statusPagamento: 'pago',
      valorSinalPagoEmCentavos: 150,
      aguardandoLiberacaoMedica: true,
    });
  });

  it('confirma se a liberação já foi aprovada antes do webhook do pagamento', () => {
    expect(
      getBookingAfterApprovedSignal(
        { status: 'pendente', valorSinalEmCentavos: 150 },
        { exigeLiberacaoMedica: true, liberacaoMedicaAprovada: true },
      ),
    ).toEqual({
      sinalPagoConfirmado: true,
      statusPagamento: 'pago',
      valorSinalPagoEmCentavos: 150,
      status: 'confirmado',
      aguardandoLiberacaoMedica: false,
    });
  });

  it('marca o sinal como pago sem reabrir nem mudar o status de um agendamento já resolvido', () => {
    expect(
      getBookingAfterApprovedSignal(
        { status: 'confirmado', valorSinalEmCentavos: 150 },
        undefined,
        150,
      ),
    ).toEqual({
      sinalPagoConfirmado: true,
      statusPagamento: 'pago',
      valorSinalPagoEmCentavos: 150,
    });
  });

  it('registra o valor do crédito aplicado junto da confirmação do sinal', () => {
    expect(
      getBookingAfterApprovedSignal(
        { status: 'pendente', valorSinalEmCentavos: 5100 },
        undefined,
        5100,
        2500,
      ),
    ).toEqual({
      sinalPagoConfirmado: true,
      statusPagamento: 'pago',
      valorSinalPagoEmCentavos: 5100,
      valorCreditoAplicadoEmCentavos: 2500,
      status: 'confirmado',
    });
  });
});
