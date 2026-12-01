export interface FirebaseServiceAccountJson {
  project_id: string;
  client_email: string;
  private_key: string;
}

export function parseFirebaseServiceAccountJson(raw: string): FirebaseServiceAccountJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      'FIREBASE_SERVICE_ACCOUNT_JSON precisa conter JSON válido. Preserve os caracteres \\n escapados da chave privada.',
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON precisa conter um objeto de conta de serviço.');
  }

  const credentials = parsed as Partial<FirebaseServiceAccountJson>;
  if (
    typeof credentials.project_id !== 'string' ||
    typeof credentials.client_email !== 'string' ||
    typeof credentials.private_key !== 'string'
  ) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON não contém os campos obrigatórios da conta.');
  }

  return credentials as FirebaseServiceAccountJson;
}
