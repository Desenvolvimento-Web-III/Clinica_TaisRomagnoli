import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, describe, it } from 'vitest';

const TEST_BUCKET_URL = 'gs://demo-clinica-local.appspot.com';

describe('Storage Rules para documento de liberação médica', () => {
  let testEnvironment: RulesTestEnvironment;

  beforeAll(async () => {
    testEnvironment = await initializeTestEnvironment({
      projectId: 'demo-clinica-local',
      storage: {
        rules: await readFile(resolve('storage.rules'), 'utf8'),
      },
    });
  });

  afterAll(async () => {
    await testEnvironment.cleanup();
  });

  it('permite ao cliente titular enviar e consultar seu documento', async () => {
    const storage = testEnvironment.authenticatedContext('cliente-1').storage(TEST_BUCKET_URL);
    const documentRef = storage.ref('liberacoes-medicas/cliente-1/documento');

    await assertSucceeds(
      documentRef.put(new Uint8Array([1, 2, 3]), { contentType: 'application/pdf' }),
    );
    await assertSucceeds(documentRef.getDownloadURL());
  });

  it('nega a outro cliente a leitura e a escrita do documento', async () => {
    const ownerStorage = testEnvironment.authenticatedContext('cliente-1').storage(TEST_BUCKET_URL);
    const ownerRef = ownerStorage.ref('liberacoes-medicas/cliente-1/documento');
    await assertSucceeds(ownerRef.put(new Uint8Array([1]), { contentType: 'application/pdf' }));

    const otherStorage = testEnvironment.authenticatedContext('cliente-2').storage(TEST_BUCKET_URL);
    const otherRef = otherStorage.ref('liberacoes-medicas/cliente-1/documento');
    await assertFails(otherRef.getDownloadURL());
    await assertFails(otherRef.put(new Uint8Array([2]), { contentType: 'application/pdf' }));
  });

  it('permite à administradora consultar o documento e bloqueia escrita administrativa', async () => {
    const ownerStorage = testEnvironment.authenticatedContext('cliente-1').storage(TEST_BUCKET_URL);
    const ownerRef = ownerStorage.ref('liberacoes-medicas/cliente-1/documento');
    await assertSucceeds(ownerRef.put(new Uint8Array([1]), { contentType: 'application/pdf' }));

    const adminStorage = testEnvironment
      .authenticatedContext('admin-1', { role: 'admin' })
      .storage(TEST_BUCKET_URL);
    const adminRef = adminStorage.ref('liberacoes-medicas/cliente-1/documento');
    await assertSucceeds(adminRef.getDownloadURL());
    await assertFails(adminRef.put(new Uint8Array([2]), { contentType: 'application/pdf' }));
  });

  it('bloqueia tipos de arquivo não autorizados', async () => {
    const storage = testEnvironment.authenticatedContext('cliente-1').storage(TEST_BUCKET_URL);
    await assertFails(
      storage
        .ref('liberacoes-medicas/cliente-1/documento')
        .put(new Uint8Array([1]), { contentType: 'text/plain' }),
    );
  });

  it('bloqueia arquivos acima de 10 MB', async () => {
    const storage = testEnvironment.authenticatedContext('cliente-1').storage(TEST_BUCKET_URL);
    await assertFails(
      storage
        .ref('liberacoes-medicas/cliente-1/documento')
        .put(new Uint8Array(10 * 1024 * 1024 + 1), { contentType: 'application/pdf' }),
    );
  });
});
