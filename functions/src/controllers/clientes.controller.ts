import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';
import { AuthError, extrairUsuarioAutenticado } from '../middlewares/auth-middleware.js';
import { FirestoreAgendamentosRepository } from '../modules/agendamentos/agendamentos-repository.js';
import { FirestoreClientesRepository } from '../modules/clientes/clientes-repository.js';
import {
  calcularRecorrenciaMensalCliente,
  ClienteBusinessError,
  listarClientes,
  obterPerfilCliente,
  registrarPerfilCliente,
} from '../modules/clientes/clientes-service.js';
import { FirestoreNotificacoesRepository } from '../modules/notificacoes/notificacoes-repository.js';
import { extrairDadosRequisicao } from './http-request.controller.js';
import { registrarAuditoriaOperacao } from '../services/auditoria-operacao.service.js';
import { responderJson } from '../views/firebase-http.view.js';

function responderErroCliente(response: Response, error: unknown): boolean {
  if (error instanceof AuthError || error instanceof ClienteBusinessError) {
    responderJson(response, error.statusCode, { error: error.message });
    return true;
  }
  return false;
}

export async function criarPerfilController(request: Request, response: Response): Promise<void> {
  if (request.method !== 'POST') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST.' });
    return;
  }

  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    const firestore = getFirestore();
    const perfil = await registrarPerfilCliente(
      request.body,
      user,
      new FirestoreClientesRepository(firestore),
      new FirestoreNotificacoesRepository(firestore),
      getAuth(),
    );
    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'cliente.perfil_criado',
      recurso: 'clientes',
      recursoId: perfil.uid,
      dadosAfetados: {
        nome: perfil.nome,
        email: perfil.email,
        telefone: perfil.telefone,
      },
      ...extrairDadosRequisicao(request),
    });
    responderJson(response, 201, {
      mensagem: 'Perfil do cliente registrado com sucesso.',
      dados: perfil,
    });
  } catch (error: unknown) {
    if (responderErroCliente(response, error)) return;
    if (error && typeof error === 'object' && 'name' in error && error.name === 'ZodError') {
      responderJson(response, 400, { error: 'Dados do perfil inválidos.', detalhes: error });
      return;
    }
    console.error('Erro ao registrar perfil do cliente:', error);
    responderJson(response, 500, { error: 'Erro interno ao registrar perfil do cliente.' });
  }
}

export async function obterPerfilController(request: Request, response: Response): Promise<void> {
  if (request.method !== 'GET') {
    responderJson(response, 405, { error: 'Método não permitido. Use GET.' });
    return;
  }

  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    const targetUid = (request.query['uid'] as string) || user.uid;
    const firestore = getFirestore();
    const perfil = await obterPerfilCliente(
      targetUid,
      user,
      new FirestoreClientesRepository(firestore),
      new FirestoreAgendamentosRepository(firestore),
    );
    responderJson(response, 200, { dados: perfil });
  } catch (error: unknown) {
    if (responderErroCliente(response, error)) return;
    console.error('Erro ao consultar perfil do cliente:', error);
    responderJson(response, 500, { error: 'Erro interno ao consultar perfil do cliente.' });
  }
}

export async function calcularRecorrenciaClienteController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    responderJson(response, 405, { error: 'Método não permitido. Use GET ou POST.' });
    return;
  }

  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    const targetUid =
      (request.query['uid'] as string) ||
      (request.body && typeof request.body === 'object' && 'uid' in request.body
        ? String(request.body.uid)
        : user.uid);
    if (targetUid !== user.uid && !user.isAdmin) {
      responderJson(response, 403, {
        error:
          'Acesso negado. Você só tem permissão para calcular a recorrência da sua própria conta.',
      });
      return;
    }
    const mesReferencia =
      (request.query['mesReferencia'] as string) ||
      (request.body && typeof request.body === 'object' && 'mesReferencia' in request.body
        ? String(request.body.mesReferencia)
        : undefined);
    const firestore = getFirestore();
    const recorrencia = await calcularRecorrenciaMensalCliente(
      targetUid,
      new FirestoreClientesRepository(firestore),
      new FirestoreAgendamentosRepository(firestore),
      mesReferencia,
    );
    responderJson(response, 200, { sucesso: true, dados: recorrencia });
  } catch (error: unknown) {
    if (responderErroCliente(response, error)) return;
    console.error('Erro ao calcular recorrência do cliente:', error);
    responderJson(response, 500, { error: 'Erro interno ao calcular recorrência do cliente.' });
  }
}

export async function listarClientesController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'GET') {
    responderJson(response, 405, { error: 'Método não permitido. Use GET.' });
    return;
  }

  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    const termoBusca =
      typeof request.query['termoBusca'] === 'string'
        ? request.query['termoBusca']
        : typeof request.query['q'] === 'string'
          ? request.query['q']
          : undefined;
    const clientes = await listarClientes(
      user,
      new FirestoreClientesRepository(getFirestore()),
      termoBusca,
    );
    responderJson(response, 200, { dados: clientes });
  } catch (error: unknown) {
    if (responderErroCliente(response, error)) return;
    console.error('Erro ao listar clientes:', error);
    responderJson(response, 500, { error: 'Erro interno ao listar clientes.' });
  }
}
