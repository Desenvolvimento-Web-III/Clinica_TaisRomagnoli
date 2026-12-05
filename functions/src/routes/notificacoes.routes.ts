import { onRequest } from 'firebase-functions/v2/https';
import {
  listarMinhasNotificacoesController,
  marcarNotificacaoLidaController,
  processarLembretesController,
} from '../controllers/notificacoes.controller.js';

export const listarMinhasNotificacoes = onRequest(
  { cors: true },
  listarMinhasNotificacoesController,
);

export const marcarNotificacaoLida = onRequest({ cors: true }, marcarNotificacaoLidaController);

export const processarLembretes = onRequest({ cors: true }, processarLembretesController);
