import { describe, expect, it } from 'vitest';
import { parseFirebaseServiceAccountJson } from './firebase-credentials.js';

describe('parseFirebaseServiceAccountJson', () => {
  it('preserva quebras de linha escapadas na chave privada da conta de serviço', () => {
    const privateKey =
      '-----BEGIN PRIVATE KEY-----\nline-one\nline-two\n-----END PRIVATE KEY-----\n';
    const json = JSON.stringify({
      project_id: 'clinic-project',
      client_email: 'firebase-admin@clinic-project.iam.gserviceaccount.com',
      private_key: privateKey,
    });

    expect(parseFirebaseServiceAccountJson(json).private_key).toBe(privateKey);
  });

  it('retorna erro seguro quando o conteúdo não é JSON válido', () => {
    expect(() => parseFirebaseServiceAccountJson('{"private_key":"raw\nnewline"}')).toThrow(
      'FIREBASE_SERVICE_ACCOUNT_JSON precisa conter JSON válido',
    );
  });

  it('recusa objetos sem os campos obrigatórios da conta de serviço', () => {
    expect(() => parseFirebaseServiceAccountJson('{"project_id":"clinic-project"}')).toThrow(
      'não contém os campos obrigatórios',
    );
  });
});
