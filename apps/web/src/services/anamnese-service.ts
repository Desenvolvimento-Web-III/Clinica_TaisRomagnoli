import {
  extrairDadosFichaAnamnese,
  type FichaAnamneseData,
  type FichaAnamneseRecord,
  type RegistrarLiberacaoMedicaInput,
} from '@clinica/shared';
import { doc, getDoc } from 'firebase/firestore';
import { environment } from '@/config/env';
import { auth, db } from '@/lib/firebase';
import { getFunctionsBaseUrl, getAuthToken } from './agendamentos-service';

export async function salvarFichaAnamneseApi(
  dados: FichaAnamneseData,
  clienteId?: string,
  token?: string | null,
): Promise<{
  sucesso: boolean;
  dados?: FichaAnamneseRecord;
  erro?: string;
  statusCode?: number;
}> {
  const authToken = token ?? (await getAuthToken());
  if (!authToken) {
    return { sucesso: false, erro: 'Usuário não autenticado.' };
  }

  try {
    const apiBaseUrl = environment.availabilityApiBaseUrl;
    if (!apiBaseUrl) {
      return {
        sucesso: false,
        erro: 'A API segura para salvar a ficha de anamnese não está configurada.',
      };
    }

    const url = `${apiBaseUrl}/salvarFichaAnamnese`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ clienteId, dados }),
    });

    const body = await response.json();
    if (!response.ok) {
      return {
        sucesso: false,
        erro: body.error || 'Erro ao salvar ficha de anamnese no servidor.',
        statusCode: response.status,
      };
    }

    return { sucesso: true, dados: body.dados };
  } catch (error) {
    return {
      sucesso: false,
      erro: error instanceof Error ? error.message : 'Falha na comunicação com o servidor.',
    };
  }
}

export async function obterFichaAnamneseApi(clienteId?: string): Promise<{
  sucesso: boolean;
  dados?: FichaAnamneseRecord;
  erro?: string;
  statusCode?: number;
}> {
  if (!auth || !db) {
    return { sucesso: false, erro: 'Usuário não autenticado.' };
  }

  if (!auth.currentUser && typeof auth.authStateReady === 'function') {
    await auth.authStateReady();
  }

  if (!auth.currentUser) {
    return { sucesso: false, erro: 'Usuário não autenticado.' };
  }

  const targetClienteId = clienteId ?? auth.currentUser.uid;
  const candidateRefs = [
    doc(db, 'anamneses', targetClienteId),
    doc(db, 'clientes', targetClienteId, 'anamneses', 'atual'),
    doc(db, 'clientes', targetClienteId, 'anamneses', 'current'),
    doc(db, 'fichas', targetClienteId),
  ];

  let firstError: unknown = null;

  for (const ref of candidateRefs) {
    try {
      const snapshot = await getDoc(ref);
      if (snapshot?.exists?.()) {
        const rawData = snapshot.data();
        const normalized = extrairDadosFichaAnamnese(rawData) ?? rawData;
        return { sucesso: true, dados: normalized as FichaAnamneseRecord };
      }
    } catch (error) {
      if (!firstError) {
        firstError = error;
      }
    }
  }

  if (firstError) {
    return {
      sucesso: false,
      erro:
        firstError instanceof Error
          ? firstError.message
          : 'Falha ao consultar a ficha de anamnese no Firestore.',
    };
  }

  return { sucesso: true, dados: undefined };
}

export async function atualizarLiberacaoMedicaApi(
  input: RegistrarLiberacaoMedicaInput,
  token?: string | null,
): Promise<{
  sucesso: boolean;
  dados?: FichaAnamneseRecord;
  erro?: string;
  statusCode?: number;
}> {
  const authToken = token ?? (await getAuthToken());
  if (!authToken) {
    return { sucesso: false, erro: 'Usuário não autenticado.' };
  }

  try {
    const apiBaseUrl =
      environment.availabilityApiBaseUrl ??
      (environment.useFirebaseEmulators ? getFunctionsBaseUrl() : null);
    if (!apiBaseUrl) {
      return {
        sucesso: false,
        erro: 'A API segura para atualizar a liberação médica não está configurada.',
      };
    }

    const url = `${apiBaseUrl}/atualizarLiberacaoMedica`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify(input),
    });

    const body = await response.json();
    if (!response.ok) {
      return {
        sucesso: false,
        erro: body.error || 'Erro ao atualizar liberação médica no servidor.',
        statusCode: response.status,
      };
    }

    return { sucesso: true, dados: body.dados };
  } catch (error) {
    return {
      sucesso: false,
      erro: error instanceof Error ? error.message : 'Falha na comunicação com o servidor.',
    };
  }
}
