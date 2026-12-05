import { randomUUID } from 'node:crypto';
import { cobrancaSinalSchema, TEMPO_RESERVA_PIX_MINUTOS } from '@clinica/shared';
import { type DecodedIdToken } from 'firebase-admin/auth';
import {
  FieldValue,
  Timestamp,
  type DocumentReference,
  type Firestore,
} from 'firebase-admin/firestore';
import { type ApiConfig } from '../config/env.js';
import { type JsonMap } from './types.js';
import { getBookingAfterApprovedSignal } from './booking-settlement.model.js';
import { calculateSignalCreditApplication } from './signal-credit.model.js';
import {
  canMarkPaymentCreationAsFailed,
  asExpirationDate,
} from './payment-reconciliation.model.js';

export function getCreditSourceFieldUpdate(
  creditAppliedInCents: number,
  creditSourceId: string | null,
  existingPayment: boolean,
): JsonMap {
  if (creditAppliedInCents > 0 && creditSourceId) {
    return { creditoAgendamentoOrigemId: creditSourceId };
  }
  return existingPayment ? { creditoAgendamentoOrigemId: FieldValue.delete() } : {};
}

interface ReservePixChargeParams {
  firestore: Firestore;
  config: ApiConfig;
  decoded: DecodedIdToken;
  booking: JsonMap;
  bookingId: string;
  bookingRef: DocumentReference;
  paymentRef: DocumentReference;
  creditRef: DocumentReference | null;
  creditSourceId: string | null;
  amountInCents: number;
  totalInCents: number;
  payerEmail: string;
  expiresAt: Date;
  now: Date;
}

/** Reserva a cobrança e o crédito de sinal em uma única transação. */
export async function reservePixCharge({
  firestore,
  config,
  decoded,
  booking,
  bookingId,
  bookingRef,
  paymentRef,
  creditRef,
  creditSourceId,
  amountInCents,
  totalInCents,
  payerEmail,
  expiresAt,
  now,
}: ReservePixChargeParams) {
  let idempotencyKey: string = randomUUID();
  let existingPayment: JsonMap | null = null;
  let amountToCollectInCents = amountInCents;
  let creditAppliedInCents = 0;
  let creditRemainingInCents = 0;
  let coveredByCredit = false;
  let creditConflict = false;

  await firestore.runTransaction(async (transaction) => {
    const existing = await transaction.get(paymentRef);
    const creditSnapshot = creditRef ? await transaction.get(creditRef) : null;
    const bookingForPayment = await transaction.get(bookingRef);
    if (existing.exists) {
      existingPayment = existing.data() as JsonMap;
      const existingData = existingPayment as JsonMap;
      if (
        existingData.status === 'pago' ||
        (existingData.dadosCobranca &&
          (existingData.dadosCobranca as JsonMap).codigoPixCopiaECola &&
          !['recusado', 'cancelado'].includes(String(existingData.status)))
      ) {
        amountToCollectInCents = Number(existingData.valorEmCentavos ?? amountInCents);
        creditAppliedInCents = Number(existingData.valorCreditoAplicadoEmCentavos ?? 0);
        creditRemainingInCents = Number(existingData.creditoRestanteEmCentavos ?? 0);
        return;
      }
      if (
        !['recusado', 'cancelado'].includes(String(existingData.status)) &&
        existingData.statusCriacao !== 'erro'
      ) {
        return;
      }
      if (existingData.statusCriacao === 'erro') {
        idempotencyKey = String(existingData.idempotencyKey || idempotencyKey);
      }
      existingPayment = null;
    }

    if (creditRef) {
      const credit = creditSnapshot?.data() as JsonMap | undefined;
      const reservedFor = credit?.creditoReservadoParaAgendamentoId;
      const reservedUntil = asExpirationDate(credit?.creditoReservadoAte);
      if (
        !creditSnapshot?.exists ||
        credit?.clienteId !== decoded.uid ||
        credit?.status !== 'cancelado' ||
        credit?.classificacaoCancelamento !== 'no_prazo' ||
        credit?.sinalRetido !== false ||
        credit?.sinalPagoConfirmado !== true ||
        credit?.sinalDisponivelReagendamento !== true ||
        (typeof reservedFor === 'string' &&
          reservedFor !== bookingId &&
          (!reservedUntil || reservedUntil.getTime() > now.getTime()))
      ) {
        creditConflict = true;
        return;
      }
      const available = Number(credit.creditoRestanteEmCentavos ?? credit.valorSinalEmCentavos);
      if (!Number.isSafeInteger(available) || available <= 0) {
        creditConflict = true;
        return;
      }
      creditAppliedInCents =
        reservedFor === bookingId && Number.isSafeInteger(credit.creditoReservadoEmCentavos)
          ? Math.min(amountInCents, Number(credit.creditoReservadoEmCentavos))
          : calculateSignalCreditApplication(amountInCents, available).appliedInCents;
      amountToCollectInCents = amountInCents - creditAppliedInCents;
      creditRemainingInCents = available - creditAppliedInCents;
      coveredByCredit = amountToCollectInCents === 0;
      if (coveredByCredit) {
        const anamneseSnapshot = await transaction.get(
          firestore.collection('anamneses').doc(String(booking.clienteId)),
        );
        if (!bookingForPayment.exists) {
          creditConflict = true;
          return;
        }
        const bookingData = bookingForPayment.data() as JsonMap;
        const bookingPaymentUpdate = getBookingAfterApprovedSignal(
          bookingData,
          anamneseSnapshot.data() as JsonMap | undefined,
          undefined,
          creditAppliedInCents,
        );
        transaction.update(creditRef, {
          creditoRestanteEmCentavos: creditRemainingInCents,
          sinalDisponivelReagendamento: creditRemainingInCents > 0,
          sinalTransferidoParaAgendamentoId: bookingId,
          sinalTransferidoEm: now.toISOString(),
          creditoReservadoParaAgendamentoId: FieldValue.delete(),
          creditoReservadoEmCentavos: FieldValue.delete(),
          creditoReservadoAte: FieldValue.delete(),
          atualizadoEm: FieldValue.serverTimestamp(),
        });
        transaction.update(bookingRef, {
          cobrancaSinalId: paymentRef.id,
          creditoAgendamentoOrigemId: creditSourceId,
          statusPagamento: 'pago',
          valorSinalPagoEmCentavos: amountInCents,
          valorCreditoAplicadoEmCentavos: creditAppliedInCents,
          sinalPagoConfirmado: true,
          pagoEm: FieldValue.serverTimestamp(),
          reservaExpiraEm: FieldValue.delete(),
          ...(bookingPaymentUpdate || {}),
          updatedAt: now.toISOString(),
        });
        transaction.set(paymentRef, {
          id: paymentRef.id,
          agendamentoId: bookingId,
          clienteId: decoded.uid,
          servicoId: booking.servicoId,
          metodoPagamento: 'credito_sinal',
          status: 'pago',
          valorEmCentavos: 0,
          valorSinalEmCentavos: amountInCents,
          valorCreditoAplicadoEmCentavos: creditAppliedInCents,
          creditoRestanteEmCentavos: creditRemainingInCents,
          creditoAgendamentoOrigemId: creditSourceId,
          tentativasMercadoPago: Array.isArray(existing.data()?.tentativasMercadoPago)
            ? existing.data()?.tentativasMercadoPago
            : [],
          moeda: 'BRL',
          criadoEm: FieldValue.serverTimestamp(),
          pagoEm: FieldValue.serverTimestamp(),
          atualizadoEm: FieldValue.serverTimestamp(),
        });
        return;
      }
      transaction.update(creditRef, {
        creditoReservadoParaAgendamentoId: bookingId,
        creditoReservadoEmCentavos: creditAppliedInCents,
        creditoReservadoAte: expiresAt.toISOString(),
        atualizadoEm: FieldValue.serverTimestamp(),
      });
      transaction.update(bookingRef, {
        creditoAgendamentoOrigemId: creditSourceId,
        updatedAt: now.toISOString(),
      });
    } else if (
      typeof bookingForPayment.data()?.creditoAgendamentoOrigemId === 'string' ||
      creditSourceId !== null
    ) {
      transaction.update(bookingRef, {
        creditoAgendamentoOrigemId: FieldValue.delete(),
        valorCreditoAplicadoEmCentavos: FieldValue.delete(),
        updatedAt: now.toISOString(),
      });
    }

    const paymentRecord = cobrancaSinalSchema.parse({
      id: paymentRef.id,
      clienteId: decoded.uid,
      clienteNome: String(booking.clienteNome || decoded.name || decoded.email || 'Cliente'),
      ...(payerEmail ? { clienteEmail: payerEmail } : {}),
      servicoId: booking.servicoId,
      servicoNome: String(booking.servicoNome || 'Serviço da clínica'),
      agendamentoId: bookingId,
      tipoCobranca: 'sinal',
      provedor: 'mercado_pago',
      valorTotalEmCentavos: totalInCents,
      percentualSinal: Math.round((amountInCents / totalInCents) * 100),
      valorSinalEmCentavos: amountInCents,
      saldoRestanteEmCentavos: totalInCents - amountInCents,
      metodoPagamento: 'pix',
      status: 'pendente',
      statusCriacao: 'criando',
      valorEmCentavos: amountToCollectInCents,
      valorCreditoAplicadoEmCentavos: creditAppliedInCents,
      creditoRestanteEmCentavos: creditRemainingInCents,
      ...(creditAppliedInCents ? { creditoAgendamentoOrigemId: creditSourceId } : {}),
      dadosCobranca: { metodo: 'pix', instrucoes: 'Aguardando geração da cobrança Pix.' },
      mercadoPago: {
        externalReference: bookingId,
        idempotencyKey,
        mpStatus: 'pending',
        transactionAmount: amountToCollectInCents / 100,
        liveMode: config.accessToken.startsWith('APP_USR-'),
      },
      expiraEmIso: expiresAt.toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    const paymentData = {
      ...paymentRecord,
      ...(existing.exists ? (existing.data() as JsonMap) : {}),
      ...paymentRecord,
      status: 'pendente',
      statusCriacao: 'criando',
      valorEmCentavos: amountToCollectInCents,
      valorCreditoAplicadoEmCentavos: creditAppliedInCents,
      creditoRestanteEmCentavos: creditRemainingInCents,
      ...getCreditSourceFieldUpdate(creditAppliedInCents, creditSourceId, existing.exists),
      moeda: 'BRL',
      idempotencyKey,
      criadoEm: FieldValue.serverTimestamp(),
      expiraEm: expiresAt.toISOString(),
      expiraEmIso: expiresAt.toISOString(),
      updatedAt: now.toISOString(),
      atualizadoEm: FieldValue.serverTimestamp(),
      mercadoPago: {
        externalReference: bookingId,
        idempotencyKey,
        mpStatus: 'pending',
        transactionAmount: amountToCollectInCents / 100,
        liveMode: config.accessToken.startsWith('APP_USR-'),
      },
      dadosCobranca: { metodo: 'pix', instrucoes: 'Aguardando geração da cobrança Pix.' },
      ...(existing.exists
        ? {
            mercadoPagoPaymentId: FieldValue.delete(),
            qrCode: FieldValue.delete(),
            qrCodeBase64: FieldValue.delete(),
            ticketUrl: FieldValue.delete(),
          }
        : {}),
    };
    if (existing.exists) transaction.set(paymentRef, paymentData, { merge: true });
    else transaction.create(paymentRef, paymentData);
  });

  return {
    idempotencyKey,
    existingPayment: existingPayment as JsonMap | null,
    amountToCollectInCents,
    creditAppliedInCents,
    creditRemainingInCents,
    coveredByCredit,
    creditConflict,
  };
}

interface CancelReplacedPixParams {
  firestore: Firestore;
  bookingId: string;
  bookingRef: DocumentReference;
  paymentRef: DocumentReference;
  mercadoPagoPaymentId: string;
  providerStatus: string;
  existingCreditSourceId: string | null;
}

export async function cancelReplacedPixCharge({
  firestore,
  bookingId,
  bookingRef,
  paymentRef,
  mercadoPagoPaymentId,
  providerStatus,
  existingCreditSourceId,
}: CancelReplacedPixParams) {
  const cancellationConfirmedAt = new Date();
  const replacementExpiration = new Date(
    cancellationConfirmedAt.getTime() + TEMPO_RESERVA_PIX_MINUTOS * 60_000,
  );
  const oldCreditId = existingCreditSourceId;
  const oldCreditRef = oldCreditId ? firestore.collection('agendamentos').doc(oldCreditId) : null;

  await firestore.runTransaction(async (transaction) => {
    const currentPaymentSnapshot = await transaction.get(paymentRef);
    const bookingSnapshot = await transaction.get(bookingRef);
    const oldCreditSnapshot = oldCreditRef ? await transaction.get(oldCreditRef) : null;
    if (!currentPaymentSnapshot.exists || !bookingSnapshot.exists) {
      throw new Error('A cobrança ou a reserva mudou durante a troca de crédito.');
    }
    const currentPayment = currentPaymentSnapshot.data() as JsonMap;
    if (
      currentPayment.status === 'pago' ||
      String(currentPayment.mercadoPagoPaymentId) !== mercadoPagoPaymentId
    ) {
      throw new Error('O pagamento mudou durante a troca de crédito.');
    }
    const previousAttempts = Array.isArray(currentPayment.tentativasMercadoPago)
      ? currentPayment.tentativasMercadoPago
      : [];
    transaction.update(paymentRef, {
      status: 'cancelado',
      statusCriacao: 'cancelado',
      mercadoPago: {
        ...((currentPayment.mercadoPago || {}) as JsonMap),
        mpStatus: providerStatus,
      },
      tentativasMercadoPago: [
        ...previousAttempts,
        {
          pagamentoId: mercadoPagoPaymentId,
          status: providerStatus,
          canceladoEm: cancellationConfirmedAt.toISOString(),
        },
      ],
      dadosCobranca: FieldValue.delete(),
      qrCode: FieldValue.delete(),
      qrCodeBase64: FieldValue.delete(),
      ticketUrl: FieldValue.delete(),
      expiraEm: replacementExpiration.toISOString(),
      expiraEmIso: replacementExpiration.toISOString(),
      atualizadoEm: FieldValue.serverTimestamp(),
      updatedAt: cancellationConfirmedAt.toISOString(),
    });

    if (
      oldCreditRef &&
      oldCreditSnapshot?.exists &&
      (oldCreditSnapshot.data() as JsonMap).creditoReservadoParaAgendamentoId === bookingId
    ) {
      transaction.update(oldCreditRef, {
        creditoReservadoParaAgendamentoId: FieldValue.delete(),
        creditoReservadoEmCentavos: FieldValue.delete(),
        creditoReservadoAte: FieldValue.delete(),
        atualizadoEm: FieldValue.serverTimestamp(),
      });
    }
    transaction.update(bookingRef, {
      creditoAgendamentoOrigemId: FieldValue.delete(),
      reservaExpiraEm: Timestamp.fromDate(replacementExpiration),
      updatedAt: cancellationConfirmedAt.toISOString(),
    });
  });
}

export async function markPaymentCreationFailed(
  firestore: Firestore,
  paymentRef: DocumentReference,
) {
  await firestore.runTransaction(async (transaction) => {
    const current = await transaction.get(paymentRef);
    if (
      current.exists &&
      canMarkPaymentCreationAsFailed((current.data() as JsonMap).statusCriacao)
    ) {
      transaction.update(paymentRef, {
        statusCriacao: 'erro',
        atualizadoEm: FieldValue.serverTimestamp(),
        updatedAt: new Date().toISOString(),
      });
    }
  });
}
