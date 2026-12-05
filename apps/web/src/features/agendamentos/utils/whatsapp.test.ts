import { describe, expect, it } from 'vitest';
import { gerarUrlWhatsappClinica } from './whatsapp';

describe('gerarUrlWhatsappClinica', () => {
  it('normaliza o WhatsApp brasileiro configurado e codifica a mensagem', () => {
    expect(gerarUrlWhatsappClinica('(11) 98765-4321', 'Olá, clínica!')).toBe(
      'https://wa.me/5511987654321?text=Ol%C3%A1%2C%20cl%C3%ADnica!',
    );
  });

  it('não gera um destino se o telefone estiver ausente ou inválido', () => {
    expect(gerarUrlWhatsappClinica('', 'Mensagem')).toBe('');
    expect(gerarUrlWhatsappClinica('123', 'Mensagem')).toBe('');
  });
});
