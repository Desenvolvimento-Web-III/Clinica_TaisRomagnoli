type JsonMap = Record<string, unknown>;

export function getBookingAfterApprovedSignal(
  booking: JsonMap,
  anamnese: JsonMap | undefined,
  paidAmountInCents?: number,
  creditAppliedInCents?: number,
): JsonMap | null {
  const paymentFields: JsonMap = {
    sinalPagoConfirmado: true,
    statusPagamento: 'pago',
    valorSinalPagoEmCentavos:
      paidAmountInCents ??
      (typeof booking.valorSinalEmCentavos === 'number' ? booking.valorSinalEmCentavos : undefined),
  };
  if (paymentFields.valorSinalPagoEmCentavos === undefined) {
    delete paymentFields.valorSinalPagoEmCentavos;
  }
  if (typeof creditAppliedInCents === 'number' && creditAppliedInCents > 0) {
    paymentFields.valorCreditoAplicadoEmCentavos = creditAppliedInCents;
  }
  if (booking.status !== 'pendente') return paymentFields;

  const requiresMedicalRelease =
    booking.exigeLiberacaoMedica === true || anamnese?.exigeLiberacaoMedica === true;
  const medicalReleaseApproved = anamnese?.liberacaoMedicaAprovada === true;
  const canConfirm = !requiresMedicalRelease || medicalReleaseApproved;

  return {
    ...paymentFields,
    ...(canConfirm
      ? {
          status: 'confirmado',
          ...(requiresMedicalRelease ? { aguardandoLiberacaoMedica: false } : {}),
        }
      : { aguardandoLiberacaoMedica: true }),
  };
}
