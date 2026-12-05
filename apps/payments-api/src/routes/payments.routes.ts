import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Firestore } from 'firebase-admin/firestore';
import type { ApiConfig } from '../config/env.js';
import { getHealth } from '../controllers/health.controller.js';
import { getPayment, postPix } from '../controllers/payments.controller.js';
import {
  postMercadoPagoWebhook,
  type PaymentsApiDependencies,
} from '../controllers/webhooks.controller.js';
import { sendJson } from '../views/http.view.js';

export async function routeRequest(
  request: IncomingMessage,
  response: ServerResponse,
  config: ApiConfig,
  firestore: Firestore,
  deps?: PaymentsApiDependencies,
) {
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  if (request.method === 'GET' && url.pathname === '/health') return getHealth(response);
  if (request.method === 'POST' && url.pathname === '/api/payments/pix') {
    return postPix(request, response, config, firestore);
  }
  if (request.method === 'POST' && url.pathname === '/api/webhooks/mercadopago') {
    return postMercadoPagoWebhook(request, response, config, firestore, url, deps);
  }
  const paymentMatch = url.pathname.match(/^\/api\/payments\/([A-Za-z0-9_-]{1,128})$/);
  if (request.method === 'GET' && paymentMatch?.[1]) {
    return getPayment(request, response, config, firestore, paymentMatch[1]);
  }
  sendJson(response, 404, { error: 'Rota não encontrada.' });
}
