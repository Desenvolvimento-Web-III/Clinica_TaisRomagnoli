import type { Firestore } from 'firebase-admin/firestore';
import type { EventoWebhookPagamento } from '@clinica/shared';

export const WEBHOOKS_PAGAMENTO_COLLECTION = 'webhooks_pagamento';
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

export function sanitizarDocId(valor: string): string {
  return valor.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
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
