import { getFirestore } from 'firebase-admin/firestore';
import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';
import {
  AuthError,
  exigirAdministrador,
  extrairUsuarioAutenticado,
  extrairUsuarioOpcional,
} from '../middlewares/auth-middleware.js';
import { FirestoreAgendamentosRepository } from '../modules/agendamentos/agendamentos-repository.js';
import { FirestoreServicosRepository } from '../modules/servicos/servicos-repository.js';
import {
  cadastrarNovoServico,
  desativarServicoExistente,
  editarServicoExistente,
  excluirServicoComProtecaoHistorico,
  listarServicosCatalog,
  obterDetalhesServico,
  reativarServicoExistente,
  ServicoBusinessError,
} from '../modules/servicos/servicos-service.js';
import { extrairDadosRequisicao } from './http-request.controller.js';
import { registrarAuditoriaOperacao } from '../services/auditoria-operacao.service.js';
import { responderJson } from '../views/firebase-http.view.js';

function responderErroServico(response: Response, error: unknown): boolean {
  if (error instanceof AuthError || error instanceof ServicoBusinessError) {
    responderJson(response, error.statusCode, { error: error.message });
    return true;
  }
  return false;
}

function obterServicoId(request: Request): string {
  return (request.body?.id ||
    request.body?.servicoId ||
    request.query['id'] ||
    request.query['servicoId']) as string;
}

export async function cadastrarServicoController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'POST') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST.' });
    return;
  }
  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    exigirAdministrador(user);
    const novo = await cadastrarNovoServico(
      request.body,
      user,
      new FirestoreServicosRepository(getFirestore()),
    );
    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'servico.cadastrado',
      recurso: 'servicos',
      recursoId: novo.id,
      dadosAfetados: {
        nome: novo.nome,
        precoEmCentavos: novo.precoEmCentavos,
        duracaoMinutos: novo.duracaoMinutos,
        ativo: novo.ativo,
      },
      ...extrairDadosRequisicao(request),
    });
    responderJson(response, 201, { mensagem: 'Serviço cadastrado com sucesso.', dados: novo });
  } catch (error: unknown) {
    if (responderErroServico(response, error)) return;
    if (error && typeof error === 'object' && 'name' in error && error.name === 'ZodError') {
      responderJson(response, 400, { error: 'Dados do serviço inválidos.', detalhes: error });
      return;
    }
    console.error('Erro ao cadastrar serviço:', error);
    responderJson(response, 500, { error: 'Erro interno ao cadastrar serviço.' });
  }
}

export async function editarServicoController(request: Request, response: Response): Promise<void> {
  if (request.method !== 'POST' && request.method !== 'PUT') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST ou PUT.' });
    return;
  }
  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    exigirAdministrador(user);
    const atualizado = await editarServicoExistente(
      request.body,
      user,
      new FirestoreServicosRepository(getFirestore()),
    );
    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'servico.editado',
      recurso: 'servicos',
      recursoId: atualizado.id,
      dadosAfetados: {
        nome: atualizado.nome,
        precoEmCentavos: atualizado.precoEmCentavos,
        duracaoMinutos: atualizado.duracaoMinutos,
        ativo: atualizado.ativo,
      },
      ...extrairDadosRequisicao(request),
    });
    responderJson(response, 200, {
      mensagem: 'Serviço atualizado com sucesso.',
      dados: atualizado,
    });
  } catch (error: unknown) {
    if (responderErroServico(response, error)) return;
    if (error && typeof error === 'object' && 'name' in error && error.name === 'ZodError') {
      responderJson(response, 400, { error: 'Dados do serviço inválidos.', detalhes: error });
      return;
    }
    console.error('Erro ao editar serviço:', error);
    responderJson(response, 500, { error: 'Erro interno ao editar serviço.' });
  }
}

export async function desativarServicoController(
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
    const desativado = await desativarServicoExistente(
      obterServicoId(request),
      user,
      new FirestoreServicosRepository(getFirestore()),
    );
    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'servico.desativado',
      recurso: 'servicos',
      recursoId: desativado.id,
      dadosAfetados: { ativo: desativado.ativo },
      ...extrairDadosRequisicao(request),
    });
    responderJson(response, 200, {
      mensagem: 'Serviço desativado com sucesso.',
      dados: desativado,
    });
  } catch (error: unknown) {
    if (responderErroServico(response, error)) return;
    console.error('Erro ao desativar serviço:', error);
    responderJson(response, 500, { error: 'Erro interno ao desativar serviço.' });
  }
}

export async function reativarServicoController(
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
    const reativado = await reativarServicoExistente(
      obterServicoId(request),
      user,
      new FirestoreServicosRepository(getFirestore()),
    );
    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'servico.reativado',
      recurso: 'servicos',
      recursoId: reativado.id,
      dadosAfetados: { ativo: reativado.ativo },
      ...extrairDadosRequisicao(request),
    });
    responderJson(response, 200, { mensagem: 'Serviço reativado com sucesso.', dados: reativado });
  } catch (error: unknown) {
    if (responderErroServico(response, error)) return;
    console.error('Erro ao reativar serviço:', error);
    responderJson(response, 500, { error: 'Erro interno ao reativar serviço.' });
  }
}

export async function excluirServicoController(
  request: Request,
  response: Response,
): Promise<void> {
  if (request.method !== 'POST' && request.method !== 'DELETE') {
    responderJson(response, 405, { error: 'Método não permitido. Use POST ou DELETE.' });
    return;
  }
  try {
    const user = await extrairUsuarioAutenticado(request.headers.authorization);
    exigirAdministrador(user);
    const id = obterServicoId(request);
    const firestore = getFirestore();
    await excluirServicoComProtecaoHistorico(
      id,
      user,
      new FirestoreServicosRepository(firestore),
      new FirestoreAgendamentosRepository(firestore),
    );
    await registrarAuditoriaOperacao({
      usuario: user,
      acao: 'servico.excluido',
      recurso: 'servicos',
      recursoId: id,
      dadosAfetados: { id },
      ...extrairDadosRequisicao(request),
    });
    responderJson(response, 200, { mensagem: 'Serviço excluído com sucesso.' });
  } catch (error: unknown) {
    if (responderErroServico(response, error)) return;
    console.error('Erro ao excluir serviço:', error);
    responderJson(response, 500, { error: 'Erro interno ao excluir serviço.' });
  }
}

export async function obterServicosController(request: Request, response: Response): Promise<void> {
  if (request.method !== 'GET') {
    responderJson(response, 405, { error: 'Método não permitido. Use GET.' });
    return;
  }
  try {
    const user = await extrairUsuarioOpcional(request.headers.authorization);
    const servicos = await listarServicosCatalog(
      user,
      request.query['todos'] !== 'true',
      new FirestoreServicosRepository(getFirestore()),
    );
    responderJson(response, 200, { dados: servicos });
  } catch (error: unknown) {
    if (responderErroServico(response, error)) return;
    console.error('Erro ao obter serviços:', error);
    responderJson(response, 500, { error: 'Erro interno ao consultar catálogo de serviços.' });
  }
}

export async function obterServicoController(request: Request, response: Response): Promise<void> {
  if (request.method !== 'GET') {
    responderJson(response, 405, { error: 'Método não permitido. Use GET.' });
    return;
  }
  try {
    const id = (request.query['id'] || request.query['servicoId']) as string;
    if (!id) {
      responderJson(response, 400, { error: 'O identificador do serviço (id) é obrigatório.' });
      return;
    }
    const servico = await obterDetalhesServico(id, new FirestoreServicosRepository(getFirestore()));
    responderJson(response, 200, { dados: servico });
  } catch (error: unknown) {
    if (responderErroServico(response, error)) return;
    console.error('Erro ao obter serviço:', error);
    responderJson(response, 500, { error: 'Erro interno ao obter serviço.' });
  }
}
