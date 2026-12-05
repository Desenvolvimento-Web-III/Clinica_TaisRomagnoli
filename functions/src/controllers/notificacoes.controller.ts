import { getFirestore } from 'firebase-admin/firestore';
import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';
import { marcarNotificacaoLidaInputSchema, type Agendamento } from '@clinica/shared';
import {
  AuthError,
  exigirAdministrador,
  extrairUsuarioAutenticado,
} from '../middlewares/auth-middleware.js';
import { FirestoreNotificacoesRepository } from '../modules/notificacoes/notificacoes-repository.js';
import {
  listarNotificacoesDoCliente,
  marcarNotificacaoComoLida,
  NotificacaoBusinessError,
  processarLembretesAgendamentos,
} from '../modules/notificacoes/notificacoes-service.js';
import { AgendamentoBusinessError } from '../modules/agendamentos/agendamentos-service.js';
import { responderJson } from '../views/firebase-http.view.js';

export async function listarMinhasNotificacoesController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'GET') {
    responderJson(response, 405, { error: 'Método não permitido. Use GET.' });
    return;
  }

  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    const apenasNaoLidas = request.query['apenasNaoLidas'] === 'true';
    const limite =
      typeof request.query['limite'] === 'string'
        ? parseInt(request.query['limite'], 10) || undefined
        : undefined;
    const notificacoes = await listarNotificacoesDoCliente(
      user.uid,
      { apenasNaoLidas, limite },
      new FirestoreNotificacoesRepository(getFirestore()),
    );
    responderJson(response, 200, { dados: notificacoes });
  } catch (error: unknown) {
    if (error instanceof AuthError || error instanceof NotificacaoBusinessError) {
      responderJson(response, error.statusCode, { error: error.message });
      return;
    }
    console.error('Erro ao listar notificações:', error);
    responderJson(response, 500, { error: 'Erro interno ao consultar notificações.' });
  }
}

export async function marcarNotificacaoLidaController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'POST' && request.method !== 'PATCH') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST ou PATCH.' });
    return;
  }

  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    const parsed = marcarNotificacaoLidaInputSchema.parse(request.body);
    const atualizada = await marcarNotificacaoComoLida(
      parsed.notificacaoId,
      user.uid,
      new FirestoreNotificacoesRepository(getFirestore()),
    );
    responderJson(response, 200, {
      mensagem: 'Notificação marcada como lida.',
      dados: atualizada,
    });
  } catch (error: unknown) {
    if (error instanceof AuthError || error instanceof NotificacaoBusinessError) {
      responderJson(response, error.statusCode, { error: error.message });
      return;
    }
    if (error && typeof error === 'object' && 'name' in error && error.name === 'ZodError') {
      responderJson(response, 400, { error: 'Dados da requisição inválidos.', detalhes: error });
      return;
    }
    console.error('Erro ao marcar notificação como lida:', error);
    responderJson(response, 500, { error: 'Erro interno ao marcar notificação como lida.' });
  }
}

export async function processarLembretesController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'POST') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST.' });
    return;
  }

  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    exigirAdministrador(
      user,
      'Acesso negado. Apenas a administração pode disparar o processamento de lembretes.',
    );
    const firestore = getFirestore();
    const agendamentosSnapshot = await firestore.collection('agendamentos').get();
    const agendamentos = agendamentosSnapshot.docs.map((doc) => doc.data() as Agendamento);
    const geradas = await processarLembretesAgendamentos(
      agendamentos,
      new FirestoreNotificacoesRepository(firestore),
      24,
    );
    responderJson(response, 200, {
      mensagem: `Processamento de lembretes concluído com sucesso. ${geradas.length} lembrete(s) gerado(s).`,
      dados: geradas,
    });
  } catch (error: unknown) {
    if (
      error instanceof AuthError ||
      error instanceof AgendamentoBusinessError ||
      error instanceof NotificacaoBusinessError
    ) {
      responderJson(response, error.statusCode, { error: error.message });
      return;
    }
    console.error('Erro ao processar lembretes:', error);
    responderJson(response, 500, { error: 'Erro interno ao processar lembretes.' });
  }
}
