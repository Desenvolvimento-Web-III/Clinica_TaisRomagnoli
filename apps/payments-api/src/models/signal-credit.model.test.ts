import { describe, expect, it } from 'vitest';
import { calculateSignalCreditApplication } from './signal-credit.model.js';

describe('calculateSignalCreditApplication', () => {
  it('reduces the charge by the available credit', () => {
    expect(calculateSignalCreditApplication(3000, 1200)).toEqual({
      appliedInCents: 1200,
      chargeInCents: 1800,
      remainingCreditInCents: 0,
    });
  });

  it('keeps excess credit available after covering the signal', () => {
    expect(calculateSignalCreditApplication(3000, 4500)).toEqual({
      appliedInCents: 3000,
      chargeInCents: 0,
      remainingCreditInCents: 1500,
    });
  });

  it('rejects invalid amounts', () => {
    expect(() => calculateSignalCreditApplication(0, 100)).toThrow();
    expect(() => calculateSignalCreditApplication(100, -1)).toThrow();
  });
});
