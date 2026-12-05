import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Firestore } from 'firebase-admin/firestore';
import type { ApiConfig } from '../config/env.js';
import { createPix } from '../services/create-pix.service.js';
import { getPaymentStatus } from '../services/payment-status.service.js';
import { sendJson, sendResult } from '../views/http.view.js';
import { authenticate, readJson } from './http-request.js';

const SESSAO_AUSENTE = { error: 'Sessão Firebase ausente.' };

export async function postPix(
  request: IncomingMessage,
  response: ServerResponse,
  config: ApiConfig,
  firestore: Firestore,
) {
  const user = await authenticate(request);
  if (!user) return sendJson(response, 401, SESSAO_AUSENTE);
  sendResult(response, await createPix(user, await readJson(request), config, firestore));
}

export async function getPayment(
  request: IncomingMessage,
  response: ServerResponse,
  config: ApiConfig,
  firestore: Firestore,
  bookingId: string,
) {
  const user = await authenticate(request);
  if (!user) return sendJson(response, 401, SESSAO_AUSENTE);
  sendResult(response, await getPaymentStatus(user, config, firestore, bookingId));
}
