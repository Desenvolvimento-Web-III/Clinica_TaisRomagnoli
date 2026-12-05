import { describe, expect, it } from 'vitest';
import { getServiceSignalInCents } from './pricing.model.js';

describe('valor do sinal do serviço', () => {
  it('prioriza o sinal configurado em centavos', () => {
    expect(getServiceSignalInCents({ sinalInCents: 6900, sinalPercentual: 30 }, 23000)).toBe(6900);
  });

  it('converte o campo legado de sinal em reais para centavos', () => {
    expect(getServiceSignalInCents({ sinal: 69 }, 23000)).toBe(6900);
  });

  it('calcula o percentual configurado ou aplica 30% como padrão', () => {
    expect(getServiceSignalInCents({ sinalPercentual: 25 }, 23000)).toBe(5750);
    expect(getServiceSignalInCents({}, 23000)).toBe(6900);
  });
});
