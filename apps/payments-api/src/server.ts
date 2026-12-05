import { createServer } from 'node:http';
import { createConfig } from './config/env.js';
import { initializeFirebaseAdmin } from './config/firebase.js';
import type { PaymentsApiDependencies } from './controllers/webhooks.controller.js';
import { routeRequest } from './routes/payments.routes.js';
import { applyCorsHeaders, sendJson } from './views/http.view.js';

export { getCreditSourceFieldUpdate } from './models/pix-charge.model.js';
export type { PaymentsApiDependencies };

export function logUnhandledPaymentsApiError(
  error: unknown,
  method: string | undefined,
  requestUrl: string | undefined,
) {
  const pathname = new URL(requestUrl || '/', 'http://localhost').pathname;
  const route = pathname.match(/^\/api\/payments\/[^/]+$/)?.[0] ? '/api/payments/:id' : pathname;
  const details =
    error instanceof Error
      ? { name: error.name, message: error.message, stack: error.stack }
      : { message: String(error) };

  // Nunca registre headers de autenticação, corpo da requisição ou query string.
  console.error('Erro interno não tratado na API de pagamentos.', {
    method: method || 'UNKNOWN',
    route,
    ...details,
  });
}

export function createPaymentsApi(
  config = createConfig(),
  firestore = initializeFirebaseAdmin(),
  deps?: PaymentsApiDependencies,
) {
  return createServer(async (request, response) => {
    applyCorsHeaders(response, request.headers.origin, config.allowedOrigins);
    if (request.method === 'OPTIONS') {
      response.writeHead(204).end();
      return;
    }

    try {
      await routeRequest(request, response, config, firestore, deps);
    } catch (error) {
      logUnhandledPaymentsApiError(error, request.method, request.url);
      const status =
        error instanceof Error && error.message.includes('Firebase ID token') ? 401 : 500;
      sendJson(response, status, {
        error: status === 401 ? 'Sessão inválida.' : 'Não foi possível processar a solicitação.',
      });
    }
  });
}

if (process.env.NODE_ENV !== 'test') {
  const config = createConfig();
  const firestore = initializeFirebaseAdmin();
  const server = createPaymentsApi(config, firestore);
  server.listen(config.port, '0.0.0.0', () => {
    console.info(`Payments API listening on port ${config.port}`);
  });
}
