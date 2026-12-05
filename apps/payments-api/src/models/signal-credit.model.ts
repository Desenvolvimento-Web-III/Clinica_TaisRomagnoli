export interface SignalCreditApplication {
  appliedInCents: number;
  chargeInCents: number;
  remainingCreditInCents: number;
}

/** Applies available appointment credit to the signal and keeps any excess. */
export function calculateSignalCreditApplication(
  signalInCents: number,
  availableCreditInCents: number,
): SignalCreditApplication {
  if (
    !Number.isSafeInteger(signalInCents) ||
    signalInCents <= 0 ||
    !Number.isSafeInteger(availableCreditInCents) ||
    availableCreditInCents < 0
  ) {
    throw new Error('Valores inválidos para aplicação do crédito de sinal.');
  }
  const appliedInCents = Math.min(signalInCents, availableCreditInCents);
  return {
    appliedInCents,
    chargeInCents: signalInCents - appliedInCents,
    remainingCreditInCents: availableCreditInCents - appliedInCents,
  };
}
