import { onRequest } from 'firebase-functions/v2/https';
import {
  cadastrarServicoController,
  desativarServicoController,
  editarServicoController,
  excluirServicoController,
  obterServicoController,
  obterServicosController,
  reativarServicoController,
} from '../controllers/servicos.controller.js';

export const cadastrarServico = onRequest({ cors: true }, cadastrarServicoController);
export const editarServico = onRequest({ cors: true }, editarServicoController);
export const desativarServico = onRequest({ cors: true }, desativarServicoController);
export const reativarServico = onRequest({ cors: true }, reativarServicoController);
export const excluirServico = onRequest({ cors: true }, excluirServicoController);
export const obterServicos = onRequest({ cors: true }, obterServicosController);
export const obterServico = onRequest({ cors: true }, obterServicoController);
