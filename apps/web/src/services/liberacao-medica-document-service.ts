import { deleteObject, getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import type { DocumentoLiberacaoMedica } from '@clinica/shared';
import { environment } from '@/config/env';
import { getFirebaseServices } from '@/lib/firebase/client';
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

  const storage = getFirebaseServices().storage;
  const storagePath = `liberacoes-medicas/${clienteId}/documento`;
  const storageRef = ref(storage, storagePath);
  await uploadBytes(storageRef, file, { contentType: file.type });

  try {
    const response = await fetch(`${apiBaseUrl}/registrarDocumentoLiberacaoMedica`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({
        clienteId,
        nomeArquivo: file.name.slice(0, 180),
        contentType: file.type,
        tamanhoBytes: file.size,
      }),
    });
    const body = await response.json();
    if (!response.ok || !body.dados) {
      throw new Error(body.error || 'Não foi possível registrar o documento na ficha.');
    }
    return body.dados as DocumentoLiberacaoMedica;
  } catch (error) {
    await deleteObject(storageRef).catch(() => undefined);
    throw error;
  }
}

export async function obterLinkDocumentoLiberacaoMedica(storagePath: string) {
  return getDownloadURL(ref(getFirebaseServices().storage, storagePath));
}
