import type { DocumentoLiberacaoMedica } from '@clinica/shared';
import { environment } from '@/config/env';
import { getAuthToken } from './agendamentos-service';

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const ALLOWED_CONTENT_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);

export async function uploadDocumentoLiberacaoMedica(file: File, clienteId: string) {
  if (!ALLOWED_CONTENT_TYPES.has(file.type)) {
    throw new Error('Envie um arquivo PDF, JPG ou PNG.');
  }
  if (file.size <= 0 || file.size > MAX_FILE_SIZE_BYTES) {
    throw new Error('O arquivo deve ter até 10 MB.');
  }

  const authToken = await getAuthToken();
  if (!authToken) throw new Error('Faça login novamente para enviar o documento.');
  const apiBaseUrl = environment.availabilityApiBaseUrl;
  if (!apiBaseUrl) throw new Error('A API da clínica não está configurada.');

  const query = new URLSearchParams({ clienteId, nomeArquivo: file.name.slice(0, 180) });
  const response = await fetch(`${apiBaseUrl}/enviarDocumentoLiberacaoMedica?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type, Authorization: `Bearer ${authToken}` },
    body: file,
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.dados) {
    throw new Error(body?.error || 'Não foi possível enviar o documento.');
  }
  return body.dados as DocumentoLiberacaoMedica;
}

/** Baixa o documento com a sessão do usuário e devolve um endereço temporário local. */
export async function obterLinkDocumentoLiberacaoMedica(storagePath: string) {
  const [origem, clienteId] = storagePath.split('/');
  if (origem !== 'servidor' || !clienteId) {
    throw new Error('Documento indisponível. Envie o arquivo novamente.');
  }
  const authToken = await getAuthToken();
  const apiBaseUrl = environment.availabilityApiBaseUrl;
  if (!authToken || !apiBaseUrl) throw new Error('Não foi possível acessar o documento.');

  const query = new URLSearchParams({ clienteId });
  const response = await fetch(`${apiBaseUrl}/baixarDocumentoLiberacaoMedica?${query}`, {
    headers: { Authorization: `Bearer ${authToken}` },
  });
  if (!response.ok) throw new Error('Não foi possível abrir o documento.');
  return URL.createObjectURL(await response.blob());
}
