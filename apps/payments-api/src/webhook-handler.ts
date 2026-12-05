import type { Firestore } from 'firebase-admin/firestore';
import { mercadoPagoWebhookPayloadSchema, type EventoWebhookPagamento } from '@clinica/shared';
import { verifyMercadoPagoWebhookSignature, type MercadoPagoPixResponse } from './mercado-pago.js';

export const WEBHOOKS_PAGAMENTO_COLLECTION = 'webhooks_pagamento';
export const DEFAULT_WEBHOOK_MAX_AGE_SECONDS = 300;
const IN_PROGRESS_LOCK_MS = 60_000;

export type ReservaEventoWebhookResult = 'processar' | 'duplicado' | 'em_andamento';

export interface WebhookEventStore {
  reservarEvento(evento: EventoWebhookPagamento): Promise<ReservaEventoWebhookResult>;
  marcarResultado(
    eventoId: string,
    atualizacao: Partial<
      Pick<
        EventoWebhookPagamento,
        'statusProcessamento' | 'pagamentoId' | 'agendamentoId' | 'erroDetalhes' | 'processadoEm'
      >
    >,
  ): Promise<void>;
  registrarEventoSemReserva(evento: EventoWebhookPagamento): Promise<void>;
}

function sanitizarDocId(valor: string): string {
  return valor.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
}

/**
 * Gera identificador determinístico para deduplicação idempotente em `/webhooks_pagamento/{eventoId}`.
 * Prioriza `mpEventId` (único por notificação do Mercado Pago); na ausência, usa `requestId`.
 */
export function construirChaveIdempotenciaWebhook(params: {
  mpEventId?: string;
  requestId?: string;
  dataId?: string;
  action?: string;
}): string {
  if (params.mpEventId) {
    return sanitizarDocId(`mp_evt_${params.mpEventId}`);
  }
  if (params.requestId) {
    return sanitizarDocId(`mp_req_${params.requestId}`);
  }
  return sanitizarDocId(
    `mp_fallback_${params.dataId || 'unknown'}_${params.action || 'event'}_${Date.now()}`,
  );
}

export class FirestoreWebhookEventStore implements WebhookEventStore {
  constructor(private readonly firestore: Firestore) {}

  async reservarEvento(evento: EventoWebhookPagamento): Promise<ReservaEventoWebhookResult> {
    const docRef = this.firestore.collection(WEBHOOKS_PAGAMENTO_COLLECTION).doc(evento.id);
    const nowMs = Date.now();

    return this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(docRef);
      if (snapshot.exists) {
        const atual = snapshot.data() as Partial<EventoWebhookPagamento>;
        if (
          atual.statusProcessamento === 'processado' ||
          atual.statusProcessamento === 'ignorado'
        ) {
          return 'duplicado';
        }
        if (atual.statusProcessamento === 'recebido' && atual.recebidoEm) {
          const recebidoMs = Date.parse(atual.recebidoEm);
          if (Number.isFinite(recebidoMs) && nowMs - recebidoMs < IN_PROGRESS_LOCK_MS) {
            return 'em_andamento';
          }
        }
      }

      transaction.set(docRef, evento, { merge: true });
      return 'processar';
    });
  }

  async marcarResultado(
    eventoId: string,
    atualizacao: Partial<
      Pick<
        EventoWebhookPagamento,
        'statusProcessamento' | 'pagamentoId' | 'agendamentoId' | 'erroDetalhes' | 'processadoEm'
      >
    >,
  ): Promise<void> {
    await this.firestore
      .collection(WEBHOOKS_PAGAMENTO_COLLECTION)
      .doc(eventoId)
      .set(atualizacao, { merge: true });
  }

  async registrarEventoSemReserva(evento: EventoWebhookPagamento): Promise<void> {
    await this.firestore
      .collection(WEBHOOKS_PAGAMENTO_COLLECTION)
      .doc(evento.id)
      .set(evento, { merge: true });
  }
}

export class InMemoryWebhookEventStore implements WebhookEventStore {
  readonly eventos = new Map<string, EventoWebhookPagamento>();

  async reservarEvento(evento: EventoWebhookPagamento): Promise<ReservaEventoWebhookResult> {
    const atual = this.eventos.get(evento.id);
    if (atual) {
      if (atual.statusProcessamento === 'processado' || atual.statusProcessamento === 'ignorado') {
        return 'duplicado';
      }
      if (atual.statusProcessamento === 'recebido') {
        const recebidoMs = Date.parse(atual.recebidoEm);
        if (Number.isFinite(recebidoMs) && Date.now() - recebidoMs < IN_PROGRESS_LOCK_MS) {
          return 'em_andamento';
        }
      }
    }
    this.eventos.set(evento.id, { ...evento });
    return 'processar';
  }

  async marcarResultado(
    eventoId: string,
    atualizacao: Partial<
      Pick<
        EventoWebhookPagamento,
        'statusProcessamento' | 'pagamentoId' | 'agendamentoId' | 'erroDetalhes' | 'processadoEm'
      >
    >,
  ): Promise<void> {
    const atual = this.eventos.get(eventoId);
    if (atual) {
      this.eventos.set(eventoId, { ...atual, ...atualizacao });
    }
  }

  async registrarEventoSemReserva(evento: EventoWebhookPagamento): Promise<void> {
    this.eventos.set(evento.id, { ...evento });
  }
}

export interface ProcessarWebhookMercadoPagoParams {
  body: Record<string, unknown>;
  url: URL;
  signature: string | undefined;
  requestId: string | undefined;
  webhookSecret: string;
  maxAgeSeconds?: number;
  nowMs?: number;
  eventStore: WebhookEventStore;
  fetchPayment: (paymentId: string) => Promise<MercadoPagoPixResponse>;
  reconcilePayment: (providerPayment: MercadoPagoPixResponse) => Promise<void>;
}

export interface ProcessarWebhookMercadoPagoResult {
  statusCode: number;
  body: Record<string, unknown>;
}

function extrairDataId(url: URL, body: Record<string, unknown>): string | null {
  const dataObj = body.data as Record<string, unknown> | undefined;
  const id = url.searchParams.get('data.id') ?? dataObj?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id).trim() || null : null;
}

/**
 * Processa o retorno de webhook do Mercado Pago garantindo:
 * 1. Verificação de assinatura HMAC-SHA256 (`x-signature`) com janela anti-replay (`ts`).
 * 2. Validação do payload de evento.
 * 3. Deduplicação idempotente persistida em `/webhooks_pagamento/{eventoId}`.
 * 4. Reconsulta oficial do pagamento na API do Mercado Pago (`Verify-on-Read`) antes da conciliação.
 */
export async function processarWebhookMercadoPago(
  params: ProcessarWebhookMercadoPagoParams,
): Promise<ProcessarWebhookMercadoPagoResult> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const dataId = extrairDataId(params.url, params.body);
  const requestId = params.requestId?.trim() || undefined;
  const parsedPayload = mercadoPagoWebhookPayloadSchema.safeParse(params.body);

  const mpEventId = parsedPayload.success
    ? parsedPayload.data.id
    : typeof params.body.id === 'string' || typeof params.body.id === 'number'
      ? String(params.body.id)
      : undefined;
  const action = parsedPayload.success
    ? parsedPayload.data.action
    : typeof params.body.action === 'string'
      ? params.body.action
      : 'unknown';
  const type = parsedPayload.success
    ? parsedPayload.data.type
    : typeof params.body.type === 'string'
      ? params.body.type
      : (params.url.searchParams.get('type') ?? 'unknown');
  const liveMode = parsedPayload.success
    ? parsedPayload.data.live_mode
    : Boolean(params.body.live_mode);

  const assinaturaValida = verifyMercadoPagoWebhookSignature({
    signature: params.signature,
    requestId,
    dataId: dataId || undefined,
    secret: params.webhookSecret,
    maxAgeSeconds: params.maxAgeSeconds ?? DEFAULT_WEBHOOK_MAX_AGE_SECONDS,
    nowMs,
  });

  if (!assinaturaValida) {
    try {
      await params.eventStore.registrarEventoSemReserva({
        id: sanitizarDocId(`mp_invalid_${requestId || mpEventId || nowMs}`),
        provedor: 'mercado_pago',
        mpEventId: mpEventId || 'desconhecido',
        mpPaymentId: dataId || 'desconhecido',
        requestId: requestId || 'ausente',
        action,
        type,
        liveMode,
        assinaturaValida: false,
        statusProcessamento: 'erro',
        erroDetalhes: 'Assinatura HMAC-SHA256 ausente, inválida ou expirada.',
        recebidoEm: nowIso,
      });
    } catch {
      // Falha na trilha de auditoria não deve mascarar a rejeição 401.
    }
    return { statusCode: 401, body: { error: 'Assinatura do webhook inválida.' } };
  }

  const eventoId = construirChaveIdempotenciaWebhook({
    mpEventId,
    requestId,
    dataId: dataId || undefined,
    action,
  });

  if (type !== 'payment' || !dataId) {
    try {
      await params.eventStore.registrarEventoSemReserva({
        id: eventoId,
        provedor: 'mercado_pago',
        mpEventId: mpEventId || eventoId,
        mpPaymentId: dataId || 'nao_aplicavel',
        requestId: requestId || 'ausente',
        action,
        type,
        liveMode,
        assinaturaValida: true,
        statusProcessamento: 'ignorado',
        recebidoEm: nowIso,
        processadoEm: nowIso,
      });
    } catch {
      // Não bloqueia resposta 200 para eventos não-pagamento.
    }
    return { statusCode: 200, body: { ok: true, ignorado: true } };
  }

  const reserva = await params.eventStore.reservarEvento({
    id: eventoId,
    provedor: 'mercado_pago',
    mpEventId: mpEventId || eventoId,
    mpPaymentId: dataId,
    requestId: requestId || 'ausente',
    action,
    type,
    liveMode,
    assinaturaValida: true,
    statusProcessamento: 'recebido',
    recebidoEm: nowIso,
  });

  if (reserva === 'duplicado' || reserva === 'em_andamento') {
    return { statusCode: 200, body: { ok: true, idempotente: true } };
  }

  try {
    const providerPayment = await params.fetchPayment(dataId);
    await params.reconcilePayment(providerPayment);

    const agendamentoId =
      typeof providerPayment.external_reference === 'string' && providerPayment.external_reference
        ? providerPayment.external_reference
        : undefined;

    await params.eventStore.marcarResultado(eventoId, {
      statusProcessamento: 'processado',
      ...(agendamentoId ? { agendamentoId, pagamentoId: `mp_${agendamentoId}` } : {}),
      processadoEm: new Date().toISOString(),
    });

    return { statusCode: 200, body: { ok: true } };
  } catch (error) {
    const mensagemErro =
      error instanceof Error ? error.message.slice(0, 500) : 'Erro ao processar webhook.';
    try {
      await params.eventStore.marcarResultado(eventoId, {
        statusProcessamento: 'erro',
        erroDetalhes: mensagemErro,
        processadoEm: new Date().toISOString(),
      });
    } catch {
      // Ignora erro secundário ao registrar falha para preservar propagação do erro principal.
    }
    throw error;
  }
}
