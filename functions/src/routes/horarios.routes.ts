import { onRequest } from 'firebase-functions/v2/https';
import {
  atualizarHorariosFuncionamentoController,
  obterHorariosFuncionamentoController,
} from '../controllers/horarios.controller.js';

export const obterHorariosFuncionamento = onRequest(
  { cors: true },
  obterHorariosFuncionamentoController,
);

export const atualizarHorariosFuncionamento = onRequest(
  { cors: true },
  atualizarHorariosFuncionamentoController,
);
