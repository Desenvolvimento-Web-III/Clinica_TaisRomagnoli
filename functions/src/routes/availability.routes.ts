import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Firestore } from 'firebase-admin/firestore';
import { consultarDisponibilidadeController } from '../controllers/availability.controller.js';
import { sendJson } from '../views/http.view.js';

export async function rotearDisponibilidade(
  request: IncomingMessage,
  response: ServerResponse,
  firestore: Firestore,
  url: URL,
): Promise<boolean> {
  if (url.pathname !== '/obterHorariosDisponiveis') return false;

  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET, OPTIONS');
    sendJson(response, 405, { error: 'Método não permitido. Use GET.' });
    return true;
  }

  await consultarDisponibilidadeController(response, firestore, url);
  return true;
}
