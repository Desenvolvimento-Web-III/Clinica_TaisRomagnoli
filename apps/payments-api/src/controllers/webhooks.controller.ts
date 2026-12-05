import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Firestore } from 'firebase-admin/firestore';
import type { ApiConfig } from '../config/env.js';
import {
  getMercadoPagoPayment,
  type MercadoPagoPixResponse,
} from '../models/mercado-pago.model.js';
import { reconcileProviderPayment } from '../models/payment.model.js';
import type { JsonMap } from '../models/types.js';
import {
  FirestoreWebhookEventStore,
  type WebhookEventStore,
} from '../models/webhook-event.model.js';
import { processarWebhookMercadoPago } from '../services/webhook.service.js';
import { sendJson, sendResult } from '../views/http.view.js';
import { readJson } from './http-request.js';

export interface PaymentsApiDependencies {
  webhookEventStore?: WebhookEventStore;
  fetchProviderPayment?: (paymentId: string) => Promise<MercadoPagoPixResponse>;
  reconcilePayment?: (providerPayment: MercadoPagoPixResponse) => Promise<void>;
}

export async function postMercadoPagoWebhook(
  request: IncomingMessage,
  response: ServerResponse,
  config: ApiConfig,
  firestore: Firestore,
  url: URL,
  deps?: PaymentsApiDependencies,
) {
  let body: JsonMap;
  try {
    body = await readJson(request);
  } catch {
    sendJson(response, 400, { error: 'Corpo JSON do webhook inválido.' });
    return;
  }

  const resultado = await processarWebhookMercadoPago({
    body,
    url,
    signature:
      typeof request.headers['x-signature'] === 'string'
        ? request.headers['x-signature']
        : undefined,
    requestId:
      typeof request.headers['x-request-id'] === 'string'
        ? request.headers['x-request-id']
        : undefined,
    webhookSecret: config.webhookSecret,
    eventStore: deps?.webhookEventStore ?? new FirestoreWebhookEventStore(firestore),
    fetchPayment:
      deps?.fetchProviderPayment ??
      ((paymentId) => getMercadoPagoPayment(paymentId, config.accessToken)),
    reconcilePayment:
      deps?.reconcilePayment ??
      ((providerPayment) => reconcileProviderPayment(firestore, providerPayment)),
  });

  sendResult(response, resultado);
}
