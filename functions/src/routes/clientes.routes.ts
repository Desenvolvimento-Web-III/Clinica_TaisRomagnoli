import { onRequest } from 'firebase-functions/v2/https';
import {
  calcularRecorrenciaClienteController,
  criarPerfilController,
  listarClientesController,
  obterPerfilController,
} from '../controllers/clientes.controller.js';

export const criarPerfil = onRequest({ cors: true }, criarPerfilController);
export const obterPerfil = onRequest({ cors: true }, obterPerfilController);
export const calcularRecorrenciaCliente = onRequest(
  { cors: true },
  calcularRecorrenciaClienteController,
);
export const listarClientesEndpoint = onRequest({ cors: true }, listarClientesController);
