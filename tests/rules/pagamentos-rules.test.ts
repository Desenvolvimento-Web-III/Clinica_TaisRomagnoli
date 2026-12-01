import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, describe, it } from 'vitest';

describe('Security Rules para modelagem de pagamentos Mercado Pago', () => {
  let testEnvironment: RulesTestEnvironment;

  beforeAll(async () => {
    testEnvironment = await initializeTestEnvironment({
      projectId: 'demo-clinica-local',
      firestore: {
        rules: await readFile(resolve('firestore.rules'), 'utf8'),
      },
    });

    await testEnvironment.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();

      await db.collection('admins').doc('admin-registry').set({
        role: 'admin',
      });

      await db
        .collection('pagamentos')
        .doc('cob-cliente-1')
        .set({
          id: 'cob-cliente-1',
          clienteId: 'cliente-1',
          clienteNome: 'Mariana Souza',
          servicoId: 'massagem-relaxante',
          servicoNome: 'Massagem Relaxante',
          agendamentoId: 'ag-1',
          tipoCobranca: 'sinal',
          provedor: 'mercado_pago',
          valorTotalEmCentavos: 18000,
          percentualSinal: 30,
          valorSinalEmCentavos: 5400,
          saldoRestanteEmCentavos: 12600,
          metodoPagamento: 'pix',
          status: 'pendente',
          mercadoPago: {
            mpPaymentId: '123456789',
            externalReference: 'cob-cliente-1',
            idempotencyKey: 'idem-cob-cliente-1',
            mpStatus: 'pending',
            transactionAmount: 54,
          },
          createdAt: '2026-12-01T12:00:00.000Z',
          updatedAt: '2026-12-01T12:00:00.000Z',
        });

      await db
        .collection('pagamentos')
        .doc('cob-cliente-1')
        .collection('transacoes')
        .doc('tx-1')
        .set({
          id: 'tx-1',
          pagamentoId: 'cob-cliente-1',
          clienteId: 'cliente-1',
          provedor: 'mercado_pago',
          mpPaymentId: '123456789',
          idempotencyKey: 'idem-cob-cliente-1',
          valorEmCentavos: 5400,
          valorLiquidoEmCentavos: 5347,
          taxaGatewayEmCentavos: 53,
          criadoEm: '2026-12-01T12:00:00.000Z',
        });

      await db.collection('creditos_sinal').doc('cred-cliente-1').set({
        id: 'cred-cliente-1',
        clienteId: 'cliente-1',
        pagamentoOrigemId: 'cob-cliente-1',
        agendamentoOrigemId: 'ag-1',
        valorEmCentavos: 5400,
        status: 'disponivel',
        motivo: 'Cancelamento com antecedência >= 3h',
        geradoEm: '2026-12-01T13:00:00.000Z',
        updatedAt: '2026-12-01T13:00:00.000Z',
      });

      await db.collection('webhooks_pagamento').doc('evt-mp-1').set({
        id: 'evt-mp-1',
        provedor: 'mercado_pago',
        mpEventId: '98765',
        mpPaymentId: '123456789',
        requestId: 'req-001',
        action: 'payment.updated',
        type: 'payment',
        liveMode: false,
        assinaturaValida: true,
        statusProcessamento: 'processado',
        recebidoEm: '2026-12-01T12:05:00.000Z',
      });
    });
  });

  afterAll(async () => {
    await testEnvironment.cleanup();
  });

  describe('/pagamentos/{pagamentoId}', () => {
    it('bloqueia qualquer acesso para visitante não autenticado', async () => {
      const anonDb = testEnvironment.unauthenticatedContext().firestore();
      await assertFails(anonDb.doc('pagamentos/cob-cliente-1').get());
      await assertFails(anonDb.collection('pagamentos').get());
      await assertFails(
        anonDb.doc('pagamentos/cob-novo').set({ clienteId: 'anon', status: 'pago' }),
      );
    });

    it('permite leitura ao cliente titular e à administradora, mas bloqueia terceiros', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-1', { role: 'cliente' })
        .firestore();
      const otherDb = testEnvironment
        .authenticatedContext('cliente-2', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-1', { role: 'admin' })
        .firestore();
      const adminRegistryDb = testEnvironment.authenticatedContext('admin-registry').firestore();

      await assertSucceeds(ownerDb.doc('pagamentos/cob-cliente-1').get());
      await assertSucceeds(
        ownerDb.collection('pagamentos').where('clienteId', '==', 'cliente-1').get(),
      );
      await assertSucceeds(adminDb.doc('pagamentos/cob-cliente-1').get());
      await assertSucceeds(adminDb.collection('pagamentos').get());
      await assertSucceeds(adminRegistryDb.doc('pagamentos/cob-cliente-1').get());

      await assertFails(otherDb.doc('pagamentos/cob-cliente-1').get());
      await assertFails(otherDb.collection('pagamentos').get());
      await assertFails(ownerDb.collection('pagamentos').get());
    });

    it('bloqueia criação, atualização e exclusão client-side até mesmo para administradora', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-1', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-1', { role: 'admin', admin: true })
        .firestore();

      await assertFails(
        ownerDb.doc('pagamentos/cob-forjado').set({
          id: 'cob-forjado',
          clienteId: 'cliente-1',
          status: 'pago',
        }),
      );
      await assertFails(ownerDb.doc('pagamentos/cob-cliente-1').update({ status: 'pago' }));
      await assertFails(ownerDb.doc('pagamentos/cob-cliente-1').delete());

      await assertFails(
        adminDb.doc('pagamentos/cob-admin').set({
          id: 'cob-admin',
          clienteId: 'cliente-1',
          status: 'pago',
        }),
      );
      await assertFails(adminDb.doc('pagamentos/cob-cliente-1').update({ status: 'pago' }));
      await assertFails(adminDb.doc('pagamentos/cob-cliente-1').delete());
    });
  });

  describe('/pagamentos/{pagamentoId}/transacoes/{transacaoId}', () => {
    it('restringe leitura exclusivamente à administradora e bloqueia escrita client-side', async () => {
      const anonDb = testEnvironment.unauthenticatedContext().firestore();
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-1', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-1', { role: 'admin' })
        .firestore();

      const txPath = 'pagamentos/cob-cliente-1/transacoes/tx-1';
      await assertFails(anonDb.doc(txPath).get());
      await assertFails(ownerDb.doc(txPath).get());
      await assertSucceeds(adminDb.doc(txPath).get());

      await assertFails(
        adminDb
          .doc('pagamentos/cob-cliente-1/transacoes/tx-nova')
          .set({ id: 'tx-nova', valorEmCentavos: 5400 }),
      );
      await assertFails(adminDb.doc(txPath).delete());
    });
  });

  describe('/creditos_sinal/{creditoId}', () => {
    it('permite leitura ao cliente titular e administradora, bloqueia terceiros e qualquer escrita', async () => {
      const anonDb = testEnvironment.unauthenticatedContext().firestore();
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-1', { role: 'cliente' })
        .firestore();
      const otherDb = testEnvironment
        .authenticatedContext('cliente-2', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-1', { role: 'admin' })
        .firestore();

      await assertFails(anonDb.doc('creditos_sinal/cred-cliente-1').get());
      await assertSucceeds(ownerDb.doc('creditos_sinal/cred-cliente-1').get());
      await assertSucceeds(
        ownerDb.collection('creditos_sinal').where('clienteId', '==', 'cliente-1').get(),
      );
      await assertSucceeds(adminDb.doc('creditos_sinal/cred-cliente-1').get());
      await assertSucceeds(adminDb.collection('creditos_sinal').get());

      await assertFails(otherDb.doc('creditos_sinal/cred-cliente-1').get());
      await assertFails(ownerDb.collection('creditos_sinal').get());

      await assertFails(
        ownerDb.doc('creditos_sinal/cred-cliente-1').update({ valorEmCentavos: 999999 }),
      );
      await assertFails(
        adminDb
          .doc('creditos_sinal/cred-novo')
          .set({ clienteId: 'cliente-1', valorEmCentavos: 100 }),
      );
      await assertFails(adminDb.doc('creditos_sinal/cred-cliente-1').delete());
    });
  });

  describe('/webhooks_pagamento/{eventoId}', () => {
    it('permite leitura somente à administradora e bloqueia qualquer escrita client-side', async () => {
      const anonDb = testEnvironment.unauthenticatedContext().firestore();
      const clientDb = testEnvironment
        .authenticatedContext('cliente-1', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-1', { role: 'admin' })
        .firestore();

      await assertFails(anonDb.doc('webhooks_pagamento/evt-mp-1').get());
      await assertFails(clientDb.doc('webhooks_pagamento/evt-mp-1').get());
      await assertFails(clientDb.collection('webhooks_pagamento').get());

      await assertSucceeds(adminDb.doc('webhooks_pagamento/evt-mp-1').get());
      await assertSucceeds(adminDb.collection('webhooks_pagamento').get());

      await assertFails(
        adminDb.doc('webhooks_pagamento/evt-mp-2').set({ provedor: 'mercado_pago' }),
      );
      await assertFails(adminDb.doc('webhooks_pagamento/evt-mp-1').delete());
    });
  });
});
