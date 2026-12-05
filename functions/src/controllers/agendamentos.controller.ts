import { getFirestore } from 'firebase-admin/firestore';
import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';
import {
  AuthError,
  exigirAdministrador,
  extrairUsuarioAutenticado,
} from '../middlewares/auth-middleware.js';
import { FirestoreAgendamentosRepository } from '../modules/agendamentos/agendamentos-repository.js';
import {
  alterarAgendamentoExistente,
  AgendamentoBusinessError,
  atualizarStatusAgendamento,
  cancelarAgendamentoExistente,
  listarAgendamentos,
  solicitarNovoAgendamento,
} from '../modules/agendamentos/agendamentos-service.js';
import { FirestoreAnamneseRepository } from '../modules/anamnese/anamnese-repository.js';
import { AnamneseBusinessError } from '../modules/anamnese/anamnese-service.js';
import { FirestoreBloqueiosRepository } from '../modules/agenda/bloqueios-repository.js';
import { FirestoreHorariosFixosRepository } from '../modules/agenda/horarios-fixos-repository.js';
import { AgendaBloqueiosBusinessError } from '../modules/agenda/agenda-bloqueios-service.js';
import { FirestoreClientesRepository } from '../modules/clientes/clientes-repository.js';
import { ClienteBusinessError } from '../modules/clientes/clientes-service.js';
import { FirestoreNotificacoesRepository } from '../modules/notificacoes/notificacoes-repository.js';
import { NotificacaoBusinessError } from '../modules/notificacoes/notificacoes-service.js';
import { FirestoreProfissionaisRepository } from '../modules/profissionais/profissionais-repository.js';
import { ProfissionalBusinessError } from '../modules/profissionais/profissionais-service.js';
import { FirestoreServicosRepository } from '../modules/servicos/servicos-repository.js';
import { ServicoBusinessError } from '../modules/servicos/servicos-service.js';
import { obterHorarios, HorariosBusinessError } from '../modules/horarios/horarios-service.js';
import { extrairDadosRequisicao } from './http-request.controller.js';
import { registrarAuditoriaOperacao } from '../services/auditoria-operacao.service.js';
import { responderJson } from '../views/firebase-http.view.js';

function responderErroAgendamento(response: Response, error: unknown): boolean {
  if (
    error instanceof AuthError ||
    error instanceof AgendamentoBusinessError ||
    error instanceof AnamneseBusinessError ||
    error instanceof AgendaBloqueiosBusinessError ||
    error instanceof ClienteBusinessError ||
    error instanceof HorariosBusinessError ||
    error instanceof NotificacaoBusinessError ||
    error instanceof ProfissionalBusinessError ||
    error instanceof ServicoBusinessError
  ) {
    responderJson(response, error.statusCode, { error: error.message });
    return true;
  }
  return false;
}

function ehZodError(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && 'name' in error && error.name === 'ZodError',
  );
}

export async function solicitarAgendamentoController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'POST') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST.' });
    return;
  }
  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    const firestore = getFirestore();
    const agendamento = await solicitarNovoAgendamento(
      request.body,
      user,
      new FirestoreAgendamentosRepository(firestore),
      new FirestoreNotificacoesRepository(firestore),
      new FirestoreServicosRepository(firestore),
      new FirestoreBloqueiosRepository(firestore),
      new FirestoreHorariosFixosRepository(firestore),
      undefined,
      new FirestoreProfissionaisRepository(firestore),
      new FirestoreAnamneseRepository(firestore),
      new Date(),
      new FirestoreClientesRepository(firestore),
    );
    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'agendamento.solicitado',
      recurso: 'agendamentos',
      recursoId: agendamento.id,
      dadosAfetados: {
        clienteId: agendamento.clienteId,
        servicoId: agendamento.servicoId,
        dataHoraInicio: agendamento.dataHoraInicio,
        dataHoraFim: agendamento.dataHoraFim,
        valorTotalEmCentavos: agendamento.valorTotalEmCentavos,
        valorSinalEmCentavos: agendamento.valorSinalEmCentavos,
        status: agendamento.status,
      },
      ...extrairDadosRequisicao(request),
    });
    responderJson(response, 201, {
      mensagem: 'Agendamento solicitado com sucesso.',
      dados: agendamento,
    });
  } catch (error: unknown) {
    if (responderErroAgendamento(response, error)) return;
    if (ehZodError(error)) {
      responderJson(response, 400, { error: 'Dados da requisição inválidos.', detalhes: error });
      return;
    }
    console.error('Erro ao processar agendamento:', error);
    responderJson(response, 500, { error: 'Erro interno ao processar agendamento.' });
  }
}

export async function alterarAgendamentoController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'POST') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST.' });
    return;
  }
  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    const firestore = getFirestore();
    const repo = new FirestoreAgendamentosRepository(firestore);
    const agendamentoAtual =
      typeof request.body?.agendamentoId === 'string'
        ? await repo.buscarPorId(request.body.agendamentoId)
        : null;
    const configuracaoHorarios = await obterHorarios(firestore, agendamentoAtual?.profissionalId);
    const agendamento = await alterarAgendamentoExistente(
      request.body,
      user,
      repo,
      new FirestoreNotificacoesRepository(firestore),
      new Date(),
      new FirestoreBloqueiosRepository(firestore),
      new FirestoreHorariosFixosRepository(firestore),
      configuracaoHorarios,
      new FirestoreProfissionaisRepository(firestore),
      new FirestoreServicosRepository(firestore),
    );
    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'agendamento.reagendado',
      recurso: 'agendamentos',
      recursoId: agendamento.id,
      dadosAfetados: {
        dataHoraInicio: agendamento.dataHoraInicio,
        dataHoraFim: agendamento.dataHoraFim,
        status: agendamento.status,
      },
      ...extrairDadosRequisicao(request),
    });
    responderJson(response, 200, {
      mensagem: 'Agendamento alterado com sucesso.',
      dados: agendamento,
    });
  } catch (error: unknown) {
    if (responderErroAgendamento(response, error)) return;
    if (ehZodError(error)) {
      responderJson(response, 400, { error: 'Dados da requisição inválidos.', detalhes: error });
      return;
    }
    console.error('Erro ao alterar agendamento:', error);
    responderJson(response, 500, { error: 'Erro interno ao alterar agendamento.' });
  }
}

export async function cancelarAgendamentoController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'POST') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST.' });
    return;
  }
  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    const firestore = getFirestore();
    const agendamento = await cancelarAgendamentoExistente(
      request.body,
      user,
      new FirestoreAgendamentosRepository(firestore),
      new FirestoreNotificacoesRepository(firestore),
    );
    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'agendamento.cancelado',
      recurso: 'agendamentos',
      recursoId:
        agendamento?.id || (request.body?.agendamentoId as string) || 'agendamento_cancelado',
      dadosAfetados: {
        classificacaoCancelamento: agendamento?.classificacaoCancelamento,
        valorSinalEmCentavos: agendamento?.valorSinalEmCentavos,
        motivoCancelamento: agendamento?.motivoCancelamento,
        status: agendamento?.status,
      },
      ...extrairDadosRequisicao(request),
    });
    responderJson(response, 200, {
      mensagem: 'Agendamento cancelado com sucesso.',
      dados: agendamento,
    });
  } catch (error: unknown) {
    if (responderErroAgendamento(response, error)) return;
    if (ehZodError(error)) {
      responderJson(response, 400, { error: 'Dados da requisição inválidos.', detalhes: error });
      return;
    }
    console.error('Erro ao cancelar agendamento:', error);
    responderJson(response, 500, { error: 'Erro interno ao cancelar agendamento.' });
  }
}

export async function atualizarStatusAgendamentoController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'POST' && request.method !== 'PATCH') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST ou PATCH.' });
    return;
  }
  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    exigirAdministrador(user);
    const firestore = getFirestore();
    const agendamento = await atualizarStatusAgendamento(
      request.body,
      user,
      new FirestoreAgendamentosRepository(firestore),
      new FirestoreNotificacoesRepository(firestore),
      undefined,
      new FirestoreAnamneseRepository(firestore),
      new FirestoreClientesRepository(firestore),
    );
    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'agendamento.status_atualizado',
      recurso: 'agendamentos',
      recursoId: agendamento.id,
      dadosAfetados: {
        status: agendamento.status,
        observacoes: request.body?.observacoes,
      },
      ...extrairDadosRequisicao(request),
    });
    responderJson(response, 200, {
      mensagem: `Status do agendamento atualizado para '${agendamento.status}' com sucesso.`,
      dados: agendamento,
    });
  } catch (error: unknown) {
    if (responderErroAgendamento(response, error)) return;
    if (ehZodError(error)) {
      responderJson(response, 400, { error: 'Dados da requisição inválidos.', detalhes: error });
      return;
    }
    console.error('Erro ao atualizar status do agendamento:', error);
    responderJson(response, 500, { error: 'Erro interno ao atualizar status do agendamento.' });
  }
}

export async function listarMeusAgendamentosController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'GET') {
    responderJson(response, 405, { error: 'Método não permitido. Use GET.' });
    return;
  }
  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    const clienteIdFiltro =
      typeof request.query['clienteId'] === 'string' ? request.query['clienteId'] : undefined;
    const lista = await listarAgendamentos(
      user,
      clienteIdFiltro,
      new FirestoreAgendamentosRepository(getFirestore()),
    );
    responderJson(response, 200, { dados: lista });
  } catch (error: unknown) {
    if (responderErroAgendamento(response, error)) return;
    console.error('Erro ao listar agendamentos:', error);
    responderJson(response, 500, { error: 'Erro interno ao listar agendamentos.' });
  }
}
