import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

describe('Security Rules: Permissões de Administradora e Propriedade de Dados do Cliente', () => {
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

  beforeEach(async () => {
    await testEnvironment.clearFirestore();

    // Semeia dados fictícios de cliente e subcoleções para testes de leitura
    await testEnvironment.withSecurityRulesDisabled(async (context) => {
      const adminDb = context.firestore();
      await adminDb.doc('clientes/cliente-joao').set({
        uid: 'cliente-joao',
        nome: 'João Silva',
        telefone: '(11)99999-1111',
        cep: '01001-000',
        email: 'joao@exemplo.com',
        role: 'cliente',
        status: 'ativo',
        createdAt: '2026-09-01T10:00:00Z',
        preferenciasContato: { whatsapp: true, email: true },
      });

      await adminDb.doc('clientes/cliente-maria').set({
        uid: 'cliente-maria',
        nome: 'Maria Souza',
        telefone: '(11)98888-2222',
        email: 'maria@exemplo.com',
        role: 'cliente',
        status: 'ativo',
        createdAt: '2026-09-02T10:00:00Z',
      });

      await adminDb.doc('clientes/cliente-joao/historico/hist-1').set({
        servico: 'Massagem Relaxante',
        data: '2026-09-10T14:00:00Z',
        status: 'concluido',
      });

      await adminDb.doc('clientes/cliente-joao/pagamentos/pag-1').set({
        valor: 15000,
        metodo: 'pix',
        status: 'confirmado',
      });

      await adminDb.doc('clientes/cliente-joao/anamneses/anam-1').set({
        queixaPrincipal: 'Dores lombares',
        contraindicacoes: [],
      });

      await adminDb.doc('clientes/cliente-joao/notificacoes/notif-1').set({
        id: 'notif-1',
        destinatarioId: 'cliente-joao',
        destinatarioTipo: 'cliente',
        evento: 'confirmacao',
        tipo: 'agendamento',
        titulo: 'Sessão Confirmada: Massagem Relaxante',
        mensagem: 'Seu agendamento foi confirmado para 10/10/2026.',
        lida: false,
        createdAt: '2026-09-01T10:00:00Z',
      });

      await adminDb.doc('agendamentos/ag-joao-1').set({
        id: 'ag-joao-1',
        clienteId: 'cliente-joao',
        clienteNome: 'João Silva',
        clienteEmail: 'joao@exemplo.com',
        clienteTelefone: '(11)99999-1111',
        servicoId: 'serv-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 18000,
        valorSinalEmCentavos: 5400,
        saldoRestanteEmCentavos: 12600,
        dataHoraInicio: '2026-10-15T14:00:00Z',
        dataHoraFim: '2026-10-15T15:00:00Z',
        intervaloAposMinutos: 30,
        profissionalId: 'prof-tais-romagnoli',
        profissionalNome: 'Tais Romagnoli',
        status: 'confirmado',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: '2026-09-01T10:00:00Z',
        updatedAt: '2026-09-01T10:00:00Z',
      });

      await adminDb.doc('agendamentos/ag-maria-1').set({
        id: 'ag-maria-1',
        clienteId: 'cliente-maria',
        clienteNome: 'Maria Souza',
        clienteEmail: 'maria@exemplo.com',
        clienteTelefone: '(11)98888-2222',
        servicoId: 'serv-terapeutica',
        servicoNome: 'Massagem Terapêutica',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 20000,
        valorSinalEmCentavos: 6000,
        saldoRestanteEmCentavos: 14000,
        dataHoraInicio: '2026-10-16T10:00:00Z',
        dataHoraFim: '2026-10-16T11:00:00Z',
        intervaloAposMinutos: 30,
        profissionalId: 'prof-tais-romagnoli',
        profissionalNome: 'Tais Romagnoli',
        status: 'confirmado',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: '2026-09-02T10:00:00Z',
        updatedAt: '2026-09-02T10:00:00Z',
      });
    });
  });

  describe('Listagem e Consulta da Coleção /clientes', () => {
    it('permite que a administradora liste todos os clientes cadastrados', async () => {
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();

      await assertSucceeds(adminDb.collection('clientes').get());
    });

    it('permite listar clientes quando a coleção /admins contém o UID autenticado com role admin', async () => {
      await testEnvironment.withSecurityRulesDisabled(async (context) => {
        await context.firestore().doc('admins/admin-registry-user').set({
          email: 'admin@exemplo.com',
          role: 'admin',
        });
      });

      const adminDb = testEnvironment.authenticatedContext('admin-registry-user').firestore();

      await assertSucceeds(adminDb.collection('clientes').get());
    });

    it('não permite que clientes se promovam criando um registro em /admins', async () => {
      const clientDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      await assertFails(clientDb.doc('admins/cliente-joao').set({ role: 'admin' }));
      await assertFails(clientDb.collection('clientes').get());
    });

    it('bloqueia a listagem de clientes para usuários clientes comuns', async () => {
      const clientDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      await assertFails(clientDb.collection('clientes').get());
    });

    it('bloqueia a listagem de clientes para visitantes não autenticados', async () => {
      const unauthDb = testEnvironment.unauthenticatedContext().firestore();
      await assertFails(unauthDb.collection('clientes').get());
    });

    it('permite consulta individual ao titular do cadastro e à administradora', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();

      await assertSucceeds(ownerDb.doc('clientes/cliente-joao').get());
      await assertSucceeds(adminDb.doc('clientes/cliente-joao').get());
    });

    it('bloqueia a consulta individual do cadastro por outros clientes ou deslogados', async () => {
      const otherClientDb = testEnvironment
        .authenticatedContext('cliente-maria', { role: 'cliente' })
        .firestore();
      const unauthDb = testEnvironment.unauthenticatedContext().firestore();

      await assertFails(otherClientDb.doc('clientes/cliente-joao').get());
      await assertFails(unauthDb.doc('clientes/cliente-joao').get());
    });
  });

  describe('Criação de Cadastro de Cliente (/clientes/{uid})', () => {
    it('permite que o cliente crie seu próprio cadastro com formato válido e status ativo', async () => {
      const newClientDb = testEnvironment
        .authenticatedContext('cliente-carlos', { role: 'cliente' })
        .firestore();

      await assertSucceeds(
        newClientDb.doc('clientes/cliente-carlos').set({
          uid: 'cliente-carlos',
          nome: 'Carlos Eduardo',
          telefone: '(11)97777-3333',
          email: 'carlos@exemplo.com',
          role: 'cliente',
          status: 'ativo',
          createdAt: new Date().toISOString(),
          preferenciasContato: { whatsapp: true, email: false },
        }),
      );
    });

    it('bloqueia tentativa de criação onde o cliente tenta se autoatribuir role admin', async () => {
      const attackerDb = testEnvironment
        .authenticatedContext('cliente-hacker', { role: 'cliente' })
        .firestore();

      await assertFails(
        attackerDb.doc('clientes/cliente-hacker').set({
          uid: 'cliente-hacker',
          nome: 'Invasor',
          telefone: '(11)99999-0000',
          email: 'hacker@exemplo.com',
          role: 'admin',
          status: 'ativo',
          createdAt: new Date().toISOString(),
        }),
      );
    });

    it('bloqueia tentativa de criar documento com UID divergente do autenticado', async () => {
      const clientDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      await assertFails(
        clientDb.doc('clientes/cliente-vitima').set({
          uid: 'cliente-vitima',
          nome: 'Vítima',
          telefone: '(11)91111-2222',
          email: 'vitima@exemplo.com',
          role: 'cliente',
          status: 'ativo',
          createdAt: new Date().toISOString(),
        }),
      );
    });

    it('bloqueia tentativa de criação contendo campos não autorizados no esquema', async () => {
      const clientDb = testEnvironment
        .authenticatedContext('cliente-novo', { role: 'cliente' })
        .firestore();

      await assertFails(
        clientDb.doc('clientes/cliente-novo').set({
          uid: 'cliente-novo',
          nome: 'Novo Cliente',
          telefone: '(11)92222-3333',
          email: 'novo@exemplo.com',
          role: 'cliente',
          status: 'ativo',
          createdAt: new Date().toISOString(),
          saldoCreditos: 1000,
        }),
      );
    });

    it('permite CPF em formato de 11 dígitos no cadastro e recusa outros formatos', async () => {
      const clientDb = testEnvironment
        .authenticatedContext('cliente-cpf', { role: 'cliente' })
        .firestore();
      const base = {
        uid: 'cliente-cpf',
        nome: 'Cliente CPF',
        telefone: '(11)97777-3333',
        email: 'cpf@exemplo.com',
        role: 'cliente',
        status: 'ativo',
        createdAt: new Date().toISOString(),
      };

      await assertSucceeds(
        clientDb.doc('clientes/cliente-cpf').set({ ...base, cpf: '52998224725' }),
      );
      const clientWithInvalidCpf = testEnvironment
        .authenticatedContext('cliente-cpf-invalido', { role: 'cliente' })
        .firestore();
      await assertFails(
        clientWithInvalidCpf.doc('clientes/cliente-cpf-invalido').set({
          ...base,
          uid: 'cliente-cpf-invalido',
          cpf: '529.982.247-25',
        }),
      );
    });

    it('bloqueia criação de cadastro por visitante não autenticado', async () => {
      const unauthDb = testEnvironment.unauthenticatedContext().firestore();

      await assertFails(
        unauthDb.doc('clientes/cliente-anonimo').set({
          uid: 'cliente-anonimo',
          nome: 'Anônimo',
          telefone: '(11)91111-0000',
          email: 'anon@exemplo.com',
          role: 'cliente',
          status: 'ativo',
          createdAt: new Date().toISOString(),
        }),
      );
    });
  });

  describe('Atualização e Exclusão de Cadastro de Cliente', () => {
    it('permite que o próprio cliente atualize seus dados de contato e preferências', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      await assertSucceeds(
        ownerDb.doc('clientes/cliente-joao').update({
          telefone: '(11)98888-9999',
          cep: '01310-100',
          nome: 'João da Silva',
          preferenciasContato: { whatsapp: false, email: true },
          updatedAt: new Date().toISOString(),
        }),
      );
    });

    it('permite sincronizar o e-mail cadastral apenas com o e-mail da sessão autenticada', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', {
          role: 'cliente',
          email: 'joao.novo@exemplo.com',
        })
        .firestore();

      await assertSucceeds(
        ownerDb.doc('clientes/cliente-joao').update({ email: 'joao.novo@exemplo.com' }),
      );
      await assertFails(
        ownerDb.doc('clientes/cliente-joao').update({ email: 'outra-pessoa@exemplo.com' }),
      );
    });

    it('permite ao titular salvar CPF normalizado e limpar o campo', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const profile = ownerDb.doc('clientes/cliente-joao');

      await assertSucceeds(profile.update({ cpf: '52998224725' }));
      await assertSucceeds(profile.update({ cpf: '' }));
    });

    it('recusa CPF formatado, incompleto ou não textual nas regras do Firestore', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const profile = ownerDb.doc('clientes/cliente-joao');

      await assertFails(profile.update({ cpf: '529.982.247-25' }));
      await assertFails(profile.update({ cpf: '123' }));
      await assertFails(profile.update({ cpf: 52998224725 }));
    });

    it('rejeita CEP inválido e alteração de campos financeiros ou administrativos', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const profile = ownerDb.doc('clientes/cliente-joao');

      await assertFails(profile.update({ cep: '1234-567' }));
      await assertFails(profile.update({ role: 'admin' }));
      await assertFails(profile.update({ saldoCreditos: 50000 }));
    });

    it('bloqueia tentativa do cliente alterar papel (role) ou status na atualização', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      await assertFails(
        ownerDb.doc('clientes/cliente-joao').update({
          role: 'admin',
        }),
      );

      await assertFails(
        ownerDb.doc('clientes/cliente-joao').update({
          status: 'inativo',
        }),
      );
    });

    it('bloqueia atualização do cadastro por terceiros', async () => {
      const otherClientDb = testEnvironment
        .authenticatedContext('cliente-maria', { role: 'cliente' })
        .firestore();

      await assertFails(
        otherClientDb.doc('clientes/cliente-joao').update({
          nome: 'Nome Alterado por Terceiro',
        }),
      );
    });

    it('bloqueia exclusão de clientes incondicionalmente no client-side', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();

      // Nem o próprio cliente nem a administradora podem deletar direto pelo client
      await assertFails(ownerDb.doc('clientes/cliente-joao').delete());
      await assertFails(adminDb.doc('clientes/cliente-joao').delete());
    });
  });

  describe('Subcoleções Restritas: Histórico, Pagamentos e Anamnese', () => {
    it('permite leitura de histórico e pagamentos somente para a administradora', async () => {
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const otherClientDb = testEnvironment
        .authenticatedContext('cliente-maria', { role: 'cliente' })
        .firestore();

      // Admin pode ler
      await assertSucceeds(adminDb.doc('clientes/cliente-joao/historico/hist-1').get());
      await assertSucceeds(adminDb.doc('clientes/cliente-joao/pagamentos/pag-1').get());

      // Cliente (mesmo sendo dono da conta) não tem acesso direto a histórico/pagamentos no Firestore
      await assertFails(ownerDb.doc('clientes/cliente-joao/historico/hist-1').get());
      await assertFails(ownerDb.doc('clientes/cliente-joao/pagamentos/pag-1').get());

      // Terceiros também não podem ler
      await assertFails(otherClientDb.doc('clientes/cliente-joao/historico/hist-1').get());
      await assertFails(otherClientDb.doc('clientes/cliente-joao/pagamentos/pag-1').get());
    });

    it('permite leitura de anamnese para o titular e para a administradora, bloqueando terceiros', async () => {
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const otherClientDb = testEnvironment
        .authenticatedContext('cliente-maria', { role: 'cliente' })
        .firestore();
      const unauthDb = testEnvironment.unauthenticatedContext().firestore();

      await assertSucceeds(adminDb.doc('clientes/cliente-joao/anamneses/anam-1').get());
      await assertSucceeds(ownerDb.doc('clientes/cliente-joao/anamneses/anam-1').get());
      await assertFails(otherClientDb.doc('clientes/cliente-joao/anamneses/anam-1').get());
      await assertFails(unauthDb.doc('clientes/cliente-joao/anamneses/anam-1').get());
    });

    it('bloqueia escrita direta client-side em histórico, pagamentos e anamnese', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();

      // Escrita bloqueada em histórico
      await assertFails(
        ownerDb.doc('clientes/cliente-joao/historico/hist-novo').set({ sessao: 'Fraude' }),
      );
      await assertFails(
        adminDb.doc('clientes/cliente-joao/historico/hist-novo').set({ sessao: 'Manual' }),
      );

      // Escrita bloqueada em pagamentos
      await assertFails(ownerDb.doc('clientes/cliente-joao/pagamentos/pag-novo').set({ valor: 0 }));
      await assertFails(
        adminDb.doc('clientes/cliente-joao/pagamentos/pag-novo').set({ valor: 100 }),
      );

      // Escrita bloqueada em anamnese
      await assertFails(
        ownerDb.doc('clientes/cliente-joao/anamneses/anam-novo').set({ dor: false }),
      );
      await assertFails(
        adminDb.doc('clientes/cliente-joao/anamneses/anam-novo').set({ dor: false }),
      );
    });
  });

  describe('Subcoleção de Notificações Internas', () => {
    it('permite leitura de notificações para o titular da conta e administradora', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();

      await assertSucceeds(ownerDb.doc('clientes/cliente-joao/notificacoes/notif-1').get());
      await assertSucceeds(adminDb.doc('clientes/cliente-joao/notificacoes/notif-1').get());
    });

    it('bloqueia leitura de notificações para terceiros e visitantes não autenticados', async () => {
      const otherClientDb = testEnvironment
        .authenticatedContext('cliente-maria', { role: 'cliente' })
        .firestore();
      const unauthDb = testEnvironment.unauthenticatedContext().firestore();

      await assertFails(otherClientDb.doc('clientes/cliente-joao/notificacoes/notif-1').get());
      await assertFails(unauthDb.doc('clientes/cliente-joao/notificacoes/notif-1').get());
    });

    it('permite que o titular atualize apenas os campos lida e updatedAt', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      await assertSucceeds(
        ownerDb.doc('clientes/cliente-joao/notificacoes/notif-1').update({
          lida: true,
          updatedAt: new Date().toISOString(),
        }),
      );
    });

    it('bloqueia atualização quando se tenta alterar outros campos como mensagem ou título', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      await assertFails(
        ownerDb.doc('clientes/cliente-joao/notificacoes/notif-1').update({
          titulo: 'Título Alterado',
        }),
      );

      await assertFails(
        ownerDb.doc('clientes/cliente-joao/notificacoes/notif-1').update({
          mensagem: 'Mensagem Alterada',
        }),
      );

      await assertFails(
        ownerDb.doc('clientes/cliente-joao/notificacoes/notif-1').update({
          lida: true,
          mensagem: 'Tentativa de adulteração de mensagem',
        }),
      );
    });

    it('bloqueia criação e exclusão direta client-side incondicionalmente', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();

      // Bloqueia criação direta pelo cliente
      await assertFails(
        ownerDb.doc('clientes/cliente-joao/notificacoes/notif-2').set({
          id: 'notif-2',
          destinatarioId: 'cliente-joao',
          destinatarioTipo: 'cliente',
          evento: 'lembrete',
          tipo: 'lembrete',
          titulo: 'Novo lembrete client-side',
          mensagem: 'Tentativa não autorizada',
          lida: false,
          createdAt: new Date().toISOString(),
        }),
      );

      // Bloqueia criação direta pela administradora
      await assertFails(
        adminDb.doc('clientes/cliente-joao/notificacoes/notif-2').set({
          id: 'notif-2',
          destinatarioId: 'cliente-joao',
          destinatarioTipo: 'cliente',
          evento: 'lembrete',
          tipo: 'lembrete',
          titulo: 'Novo lembrete client-side admin',
          mensagem: 'Tentativa não autorizada',
          lida: false,
          createdAt: new Date().toISOString(),
        }),
      );

      // Bloqueia exclusão direta pelo cliente
      await assertFails(ownerDb.doc('clientes/cliente-joao/notificacoes/notif-1').delete());

      // Bloqueia exclusão direta pela administradora
      await assertFails(adminDb.doc('clientes/cliente-joao/notificacoes/notif-1').delete());
    });
  });

  describe('Propriedade do Cliente e Permissões de Agendamentos (/agendamentos/{agendamentoId})', () => {
    it('exige vencimento de reserva Pix válido, limitado a 30 minutos', async () => {
      await testEnvironment.withSecurityRulesDisabled(async (context) => {
        await context
          .firestore()
          .doc('anamneses/cliente-joao')
          .set({ consentimentoConfirmado: true });
        await context.firestore().doc('servicos/serv-relaxante').set({
          active: true,
          name: 'Massagem Relaxante',
        });
      });

      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const agora = Date.now();
      const reservaBase = {
        clienteId: 'cliente-joao',
        clienteNome: 'João Silva',
        clienteEmail: 'joao@exemplo.com',
        clienteTelefone: '(11)99999-1111',
        servicoId: 'serv-relaxante',
        servicoNome: 'Massagem Relaxante',
        duracaoMinutos: 60,
        valorTotalEmCentavos: 18000,
        valorSinalEmCentavos: 5400,
        saldoRestanteEmCentavos: 12600,
        dataHoraInicio: '2026-12-15T14:00:00.000Z',
        dataHoraFim: '2026-12-15T15:00:00.000Z',
        intervaloAposMinutos: 30,
        profissionalId: 'prof-tais-romagnoli',
        profissionalNome: 'Tais Romagnoli',
        status: 'pendente',
        metodoPagamento: 'pix',
        origem: 'app_cliente',
        sinalIsento: false,
        createdAt: new Date(agora).toISOString(),
        updatedAt: new Date(agora).toISOString(),
      };

      await assertSucceeds(
        ownerDb.doc('agendamentos/ag-valid-expiration').set({
          ...reservaBase,
          id: 'ag-valid-expiration',
          reservaExpiraEm: new Date(agora + 29 * 60_000),
        }),
      );
      await assertSucceeds(
        ownerDb.doc('agendamentos/ag-card-without-expiration').set({
          ...reservaBase,
          id: 'ag-card-without-expiration',
          metodoPagamento: 'cartao',
        }),
      );
      await assertFails(
        ownerDb.doc('agendamentos/ag-missing-expiration').set({
          ...reservaBase,
          id: 'ag-missing-expiration',
        }),
      );
      await assertFails(
        ownerDb.doc('agendamentos/ag-long-expiration').set({
          ...reservaBase,
          id: 'ag-long-expiration',
          reservaExpiraEm: new Date(agora + 31 * 60_000),
        }),
      );
      await assertFails(
        ownerDb.doc('agendamentos/ag-string-expiration').set({
          ...reservaBase,
          id: 'ag-string-expiration',
          reservaExpiraEm: new Date(agora + 10 * 60_000).toISOString(),
        }),
      );
    });

    it('permite leitura individual (get) para o cliente dono do agendamento', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      await assertSucceeds(ownerDb.doc('agendamentos/ag-joao-1').get());
    });

    it('bloqueia leitura individual (get) para outro cliente que não seja o titular', async () => {
      const otherClientDb = testEnvironment
        .authenticatedContext('cliente-maria', { role: 'cliente' })
        .firestore();

      await assertFails(otherClientDb.doc('agendamentos/ag-joao-1').get());
    });

    it('bloqueia leitura individual (get) para visitante não autenticado', async () => {
      const unauthDb = testEnvironment.unauthenticatedContext().firestore();

      await assertFails(unauthDb.doc('agendamentos/ag-joao-1').get());
    });

    it('permite consulta/listagem filtrada por clienteId correspondente ao UID autenticado', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      await assertSucceeds(
        ownerDb.collection('agendamentos').where('clienteId', '==', 'cliente-joao').get(),
      );
    });

    it('bloqueia consulta/listagem sem filtro ou filtrando outro cliente', async () => {
      const clientDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      // Consulta/Listagem geral sem filtro de clienteId
      await assertFails(clientDb.collection('agendamentos').get());

      // Consulta/Listagem filtrando agendamentos de outro cliente
      await assertFails(
        clientDb.collection('agendamentos').where('clienteId', '==', 'cliente-maria').get(),
      );
    });

    it('permite que a administradora leia individualmente qualquer agendamento e liste todos sem filtro', async () => {
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();

      // Leitura individual de agendamentos de clientes distintos
      await assertSucceeds(adminDb.doc('agendamentos/ag-joao-1').get());
      await assertSucceeds(adminDb.doc('agendamentos/ag-maria-1').get());

      // Consulta/Listagem geral sem filtros
      await assertSucceeds(adminDb.collection('agendamentos').get());
    });

    it('bloqueia escrita direta client-side (create, update, delete) incondicionalmente para clientes e administradora', async () => {
      const clientDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();

      // Criação direta (create)
      await assertFails(
        clientDb.doc('agendamentos/ag-joao-2').set({
          clienteId: 'cliente-joao',
          servicoId: 'serv-relaxante',
          status: 'confirmado',
        }),
      );
      await assertFails(
        adminDb.doc('agendamentos/ag-novo-admin').set({
          clienteId: 'cliente-maria',
          servicoId: 'serv-relaxante',
          status: 'confirmado',
        }),
      );

      // Atualização direta (update)
      await assertFails(
        clientDb.doc('agendamentos/ag-joao-1').update({
          status: 'cancelado',
        }),
      );
      await assertFails(
        adminDb.doc('agendamentos/ag-joao-1').update({
          status: 'cancelado',
        }),
      );

      // Exclusão direta (delete)
      await assertFails(clientDb.doc('agendamentos/ag-joao-1').delete());
      await assertFails(adminDb.doc('agendamentos/ag-joao-1').delete());
    });
  });

  describe('Proteção de campos administrativos de liberação médica em /anamneses e /fichas', () => {
    it('bloqueia cliente de definir ou alterar campos de liberação médica diretamente no Firestore', async () => {
      const ownerDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();

      await testEnvironment.withSecurityRulesDisabled(async (context) => {
        await context
          .firestore()
          .doc('anamneses/cliente-joao')
          .set({
            clienteId: 'cliente-joao',
            objetivoPrincipal: 'Alívio de dor lombar',
            exigeLiberacaoMedica: true,
            contraindicacoes: ['Tratamento Oncológico: Em acompanhamento'],
            liberacaoMedicaAprovada: false,
          });
      });

      // Bloqueia criação direta tentando burlar liberação médica
      await assertFails(
        ownerDb.doc('anamneses/cliente-joao-bypass').set({
          clienteId: 'cliente-joao',
          objetivoPrincipal: 'Relaxamento',
          liberacaoMedicaAprovada: true,
        }),
      );

      // Bloqueia update tentando aprovar liberação médica ou desligar exigência clínica
      await assertFails(
        ownerDb.doc('anamneses/cliente-joao').update({
          liberacaoMedicaAprovada: true,
        }),
      );
      await assertFails(
        ownerDb.doc('anamneses/cliente-joao').update({
          exigeLiberacaoMedica: false,
        }),
      );
      await assertFails(
        ownerDb.doc('anamneses/cliente-joao').update({
          contraindicacoes: [],
        }),
      );

      // Permite atualização comum do próprio cliente sem tocar campos restritos
      await assertSucceeds(
        ownerDb.doc('anamneses/cliente-joao').update({
          observacoesAdicionais: 'Preferência por ambiente aquecido',
        }),
      );
    });

    it('permite que a administradora registre e aprove a liberação médica em /anamneses', async () => {
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();

      await testEnvironment.withSecurityRulesDisabled(async (context) => {
        await context
          .firestore()
          .doc('anamneses/cliente-maria')
          .set({
            clienteId: 'cliente-maria',
            objetivoPrincipal: 'Drenagem linfática',
            exigeLiberacaoMedica: true,
            contraindicacoes: ['Cardíaco: Uso de marca-passo'],
            liberacaoMedicaAprovada: false,
          });
      });

      await assertSucceeds(
        adminDb.doc('anamneses/cliente-maria').update({
          liberacaoMedicaAprovada: true,
          liberacaoMedicaObservacoes: 'Atestado médico apresentado presencialmente.',
        }),
      );
    });
  });

  describe('Fila de lembretes administrativos em /fila_lembretes', () => {
    const lembrete = {
      agendamentoId: 'ag-joao-1',
      dataHoraInicio: '2026-10-15T14:00:00Z',
      status: 'enviado',
      enviadoEm: '2026-10-14T14:00:00Z',
      mensagemPersonalizada: 'Olá, João!',
      updatedAt: '2026-10-14T14:00:00Z',
    };

    it('permite à administradora ler, criar e atualizar o estado do lembrete do agendamento', async () => {
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();
      const ref = adminDb.doc('fila_lembretes/ag-joao-1');
      await assertSucceeds(ref.set(lembrete));
      await assertSucceeds(ref.get());
      await assertSucceeds(ref.update({ status: 'pendente', enviadoEm: null }));
      await assertSucceeds(adminDb.collection('fila_lembretes').get());
    });

    it('nega leitura e gravação por clientes e usuários anônimos', async () => {
      const clientDb = testEnvironment
        .authenticatedContext('cliente-joao', { role: 'cliente' })
        .firestore();
      const unauthDb = testEnvironment.unauthenticatedContext().firestore();
      await assertFails(clientDb.doc('fila_lembretes/ag-joao-1').set(lembrete));
      await assertFails(clientDb.doc('fila_lembretes/ag-joao-1').get());
      await assertFails(clientDb.collection('fila_lembretes').get());
      await assertFails(unauthDb.doc('fila_lembretes/ag-joao-1').set(lembrete));
    });

    it('nega payloads que não correspondem ao agendamento ou contêm dados extras', async () => {
      const adminDb = testEnvironment
        .authenticatedContext('admin-tais', { role: 'admin' })
        .firestore();
      await assertFails(
        adminDb
          .doc('fila_lembretes/ag-joao-1')
          .set({ ...lembrete, dataHoraInicio: '2026-10-16T14:00:00Z' }),
      );
      await assertFails(
        adminDb
          .doc('fila_lembretes/ag-joao-1')
          .set({ ...lembrete, clienteTelefone: '(11)99999-1111' }),
      );
      await assertFails(
        adminDb
          .doc('fila_lembretes/ag-inexistente')
          .set({ ...lembrete, agendamentoId: 'ag-inexistente' }),
      );
    });
  });
});
