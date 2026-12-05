type ServicePaymentValues = {
  sinalInCents?: unknown;
  sinalCentavos?: unknown;
  sinal?: unknown;
  sinalPercentual?: unknown;
};

export function getServiceSignalInCents(
  service: ServicePaymentValues,
  totalInCents: number,
): number | null {
  const fixedCents = Number(service.sinalInCents ?? service.sinalCentavos);
  if (Number.isSafeInteger(fixedCents) && fixedCents > 0) return fixedCents;

  const legacyReais = Number(service.sinal);
  if (Number.isFinite(legacyReais) && legacyReais > 0) return Math.round(legacyReais * 100);

  const percent = Number(service.sinalPercentual);
  if (Number.isFinite(percent) && percent > 0 && percent <= 100) {
    return Math.round(totalInCents * (percent / 100));
  }

  return Math.round(totalInCents * 0.3);
}

export function getServicePriceInCents(service: Record<string, unknown>): number | null {
  const cents = Number(service.precoEmCentavos ?? service.precoCentavos ?? service.priceInCents);
  if (Number.isSafeInteger(cents) && cents > 0) return cents;
  const reais = Number(service.preco ?? service.price);
  if (Number.isFinite(reais) && reais > 0) return Math.round(reais * 100);
  return null;
}
