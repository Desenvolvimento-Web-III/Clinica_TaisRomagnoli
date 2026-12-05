import { onRequest } from 'firebase-functions/v2/https';
import {
  alterarAgendamentoController,
  atualizarStatusAgendamentoController,
  cancelarAgendamentoController,
  listarMeusAgendamentosController,
  solicitarAgendamentoController,
} from '../controllers/agendamentos.controller.js';

export const solicitarAgendamento = onRequest({ cors: true }, solicitarAgendamentoController);
export const alterarAgendamento = onRequest({ cors: true }, alterarAgendamentoController);
export const cancelarAgendamento = onRequest({ cors: true }, cancelarAgendamentoController);
export const atualizarStatusAgendamento = onRequest(
  { cors: true },
  atualizarStatusAgendamentoController,
);
export const listarMeusAgendamentos = onRequest({ cors: true }, listarMeusAgendamentosController);
