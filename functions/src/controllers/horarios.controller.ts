import { getFirestore } from 'firebase-admin/firestore';
import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';
import {
  AuthError,
  exigirAdministrador,
  extrairUsuarioAutenticado,
} from '../middlewares/auth-middleware.js';
import {
  HorariosBusinessError,
  obterHorarios,
  salvarHorarios,
} from '../modules/horarios/horarios-service.js';
import { extrairDadosRequisicao } from './http-request.controller.js';
import { registrarAuditoriaOperacao } from '../services/auditoria-operacao.service.js';
import { responderJson } from '../views/firebase-http.view.js';

export async function obterHorariosFuncionamentoController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'GET') {
    responderJson(response, 405, { error: 'Método não permitido. Use GET.' });
    return;
  }

  try {
    const professionalId =
      typeof request.query['professionalId'] === 'string'
        ? request.query['professionalId']
        : undefined;
    const horarios = await obterHorarios(getFirestore(), professionalId);
    responderJson(response, 200, horarios);
  } catch (error) {
    console.error('Erro ao obter horários de funcionamento:', error);
    responderJson(response, 500, { error: 'Erro interno ao consultar horários de funcionamento.' });
  }
}

export async function atualizarHorariosFuncionamentoController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'POST' && request.method !== 'PUT') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST ou PUT.' });
    return;
  }

  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    exigirAdministrador(
      user,
      'Acesso negado. Apenas a administradora possui permissão para alterar os horários.',
    );

    const resultado = await salvarHorarios(getFirestore(), request.body, user.uid);

    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'horarios_funcionamento.atualizados',
      recurso: 'configuracoes',
      recursoId: 'horarios_funcionamento',
      dadosAfetados: {
        totalDiasConfigurados: Array.isArray(request.body) ? request.body.length : 0,
      },
      ...extrairDadosRequisicao(request),
    });

    responderJson(response, 200, {
      mensagem: 'Horários de funcionamento atualizados com sucesso.',
      dados: resultado,
    });
  } catch (error: unknown) {
    if (error instanceof AuthError || error instanceof HorariosBusinessError) {
      responderJson(response, error.statusCode, { error: error.message });
      return;
    }
    if (error && typeof error === 'object' && 'name' in error && error.name === 'ZodError') {
      responderJson(response, 400, { error: 'Dados inválidos.', detalhes: error });
      return;
    }
    console.error('Erro ao atualizar horários de funcionamento:', error);
    responderJson(response, 500, { error: 'Erro interno ao salvar horários de funcionamento.' });
  }
}
