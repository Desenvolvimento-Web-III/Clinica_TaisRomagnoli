type JsonMap = Record<string, unknown>;

export function getBookingAfterApprovedSignal(
  booking: JsonMap,
  anamnese: JsonMap | undefined,
): JsonMap | null {
  if (booking.status !== 'pendente') return null;

  const requiresMedicalRelease =
    booking.exigeLiberacaoMedica === true || anamnese?.exigeLiberacaoMedica === true;
  const medicalReleaseApproved = anamnese?.liberacaoMedicaAprovada === true;
  const canConfirm = !requiresMedicalRelease || medicalReleaseApproved;

  return {
    sinalPagoConfirmado: true,
    ...(canConfirm
      ? {
          status: 'confirmado',
          ...(requiresMedicalRelease ? { aguardandoLiberacaoMedica: false } : {}),
        }
      : { aguardandoLiberacaoMedica: true }),
  };
}
