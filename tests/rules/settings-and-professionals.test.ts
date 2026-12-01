import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, describe, it } from 'vitest';

describe('Regras de Segurança para Configurações, Profissionais e Serviços', () => {
  let testEnvironment: RulesTestEnvironment;

  beforeAll(async () => {
    testEnvironment = await initializeTestEnvironment({
      projectId: 'demo-clinica-local',
      firestore: {
        rules: await readFile(resolve('firestore.rules'), 'utf8'),
      },
    });
  });

  afterAll(async () => {
    await testEnvironment.cleanup();
  });

  it('permite leitura pública de configurações da clínica e bloqueia escrita por cliente', async () => {
    const unauthenticatedDb = testEnvironment.unauthenticatedContext().firestore();
    const settingsRef = unauthenticatedDb.doc('configuracoes/geral');

    // Leitura liberada para visualização das regras no agendamento
    await assertSucceeds(settingsRef.get());

    // Escrita bloqueada para clientes não autorizados
    const clientDb = testEnvironment.authenticatedContext('cliente-qualquer').firestore();
    const clientSettingsRef = clientDb.doc('configuracoes/geral');
    await assertFails(clientSettingsRef.set({ percentualSinal: 0 }));
  });

  it('permite leitura pública de profissionais e bloqueia escrita não autorizada', async () => {
    const unauthenticatedDb = testEnvironment.unauthenticatedContext().firestore();
    const profRef = unauthenticatedDb.doc('profissionais/prof-tais-romagnoli');

    // Leitura liberada para exibir na grade de agendamentos
    await assertSucceeds(profRef.get());

    // Escrita bloqueada para cliente
    const clientDb = testEnvironment.authenticatedContext('cliente-qualquer').firestore();
    const clientProfRef = clientDb.doc('profissionais/prof-tais-romagnoli');
    await assertFails(clientProfRef.set({ nome: 'Invasor' }));
  });

  it('mantém o catálogo público para leitura e limita toda alteração de serviço à administradora', async () => {
    const unauthenticatedDb = testEnvironment.unauthenticatedContext().firestore();
    const serviceRef = unauthenticatedDb.doc('servicos/massagem-relaxante');

    // Leitura pública liberada para catálogo de serviços
    await assertSucceeds(serviceRef.get());

    await testEnvironment.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc('servicos/massagem-relaxante').set({
        name: 'Massagem Relaxante',
        active: true,
        priceInCents: 18000,
      });
    });

    // Clientes podem consultar o catálogo para agendar, mas não podem criar,
    // alterar preço/estado, nem excluir serviços.
    const clientDb = testEnvironment
      .authenticatedContext('cliente-qualquer', { role: 'cliente' })
      .firestore();
    const clientServiceRef = clientDb.doc('servicos/massagem-relaxante');
    await assertSucceeds(clientServiceRef.get());
    await assertFails(
      clientDb.doc('servicos/novo-servico').set({ name: 'Serviço Não Autorizado' }),
    );
    await assertFails(clientServiceRef.update({ priceInCents: 1 }));
    await assertFails(clientServiceRef.update({ active: false }));
    await assertFails(clientServiceRef.delete());

    // Apenas uma sessão com papel administrativo pode gerir o catálogo.
    const adminDb = testEnvironment
      .authenticatedContext('admin-user', { role: 'admin' })
      .firestore();
    const adminServiceRef = adminDb.doc('servicos/novo-servico');
    await assertSucceeds(adminServiceRef.set({ name: 'Novo Serviço', active: true }));
    await assertSucceeds(adminServiceRef.update({ name: 'Serviço alterado', priceInCents: 19000 }));
    await assertSucceeds(adminServiceRef.update({ active: false }));
    await assertSucceeds(adminServiceRef.delete());
  });

  it('impede criação ou modificação de usuário com privilégio administrativo direto pelo cliente', async () => {
    const clientDb = testEnvironment.authenticatedContext('cliente-qualquer').firestore();
    const userRef = clientDb.doc('usuarios/admin-tais-romagnoli');

    await assertFails(userRef.set({ role: 'admin' }));
  });
});
