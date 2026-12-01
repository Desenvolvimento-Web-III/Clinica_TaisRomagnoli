import { describe, expect, it } from 'vitest';
import { normalizarCpf, validarCpf } from './cpf.js';

describe('CPF', () => {
  it('normaliza a máscara para guardar somente os dígitos', () => {
    expect(normalizarCpf('529.982.247-25')).toBe('52998224725');
  });

  it('valida dígitos verificadores e rejeita sequências inválidas', () => {
    expect(validarCpf('529.982.247-25')).toBe(true);
    expect(validarCpf('123.456.789-00')).toBe(false);
    expect(validarCpf('111.111.111-11')).toBe(false);
  });
});
