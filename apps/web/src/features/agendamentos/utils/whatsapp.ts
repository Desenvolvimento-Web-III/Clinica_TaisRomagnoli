export function gerarUrlWhatsappClinica(telefone: string, mensagem: string): string {
  const digitos = telefone.replace(/\D/g, '');
  const numero =
    digitos.startsWith('55') && digitos.length >= 12
      ? digitos
      : digitos.length === 10 || digitos.length === 11
        ? `55${digitos}`
        : '';

  if (!numero) return '';
  return `https://wa.me/${numero}?text=${encodeURIComponent(mensagem)}`;
}
