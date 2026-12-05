import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import {
  cobrancaSinalSchema,
  normalizarCpf,
  TEMPO_RESERVA_PIX_MINUTOS,
  validarCpf,
} from '@clinica/shared';
import { getAuth } from 'firebase-admin/auth';
import {
  FieldValue,
  getFirestore,
  Timestamp,
  type DocumentReference,
  type Firestore,
} from 'firebase-admin/firestore';
import {
  cancelMercadoPagoPayment,
  createMercadoPagoPixPayment,
  getMercadoPagoPayment,
  mapMercadoPagoStatus,
  MercadoPagoRequestError,
  type MercadoPagoPixResponse,
} from './mercado-pago.js';
import {
  FirestoreWebhookEventStore,
  processarWebhookMercadoPago,
  type WebhookEventStore,
} from './webhook-handler.js';
import { getServiceSignalInCents } from './pricing.js';
import { getBookingAfterApprovedSignal } from './booking-settlement.js';
import { calculateSignalCreditApplication } from './signal-credit.js';
import { parseFirebaseServiceAccountJson } from './firebase-credentials.js';
import {
  canMarkPaymentCreationAsFailed,
  getExpirationTimeMillis,
  matchesMercadoPagoPayment,
  resolvePaymentStatusAfterCreation,
  shouldReleaseExpiredPixReservation,
} from './payment-reconciliation.js';

type JsonMap = Record<string, unknown>;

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

interface ApiConfig {
  accessToken: string;
  webhookSecret: string;
  webhookUrl: string;
  allowedOrigins: Set<string>;
  port: number;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  return value;
}

function createConfig(): ApiConfig {
  return {
    accessToken: requiredEnv('MERCADO_PAGO_ACCESS_TOKEN'),
    webhookSecret: requiredEnv('MERCADO_PAGO_WEBHOOK_SECRET'),
    webhookUrl: requiredEnv('MERCADO_PAGO_WEBHOOK_URL'),
    allowedOrigins: new Set(
      requiredEnv('PAYMENTS_API_ALLOWED_ORIGINS')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
    port: Number(process.env.PORT || 8081),
  };
}

function initializeFirebaseAdmin() {
  if (getApps().length) return getFirestore();
  const rawCredentials = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  const useEmulators =
    Boolean(process.env.FIRESTORE_EMULATOR_HOST) &&
    Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const credentials = rawCredentials ? parseFirebaseServiceAccountJson(rawCredentials) : null;
  if (!credentials && !useEmulators) {
    throw new Error('Configure FIREBASE_SERVICE_ACCOUNT_JSON ou os emuladores Firebase locais.');
  }
  const app = initializeApp({
    ...(credentials ? { credential: cert(credentials as ServiceAccount) } : {}),
    projectId: credentials?.project_id || process.env.FIREBASE_PROJECT_ID || 'demo-clinica-local',
  });
  return getFirestore(app);
}

function sendJson(response: ServerResponse, status: number, body: JsonMap) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<JsonMap> {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk.toString();
    if (raw.length > 32_000) throw new Error('Corpo da solicitação excede o limite.');
  }
  const parsed: unknown = raw ? JSON.parse(raw) : {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Corpo JSON inválido.');
  }
  return parsed as JsonMap;
}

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

function asExpirationDate(value: unknown): Date | null {
  const timestamp = getExpirationTimeMillis(value);
  return timestamp === null ? null : new Date(timestamp);
}

function getServicePriceInCents(service: JsonMap): number | null {
  const cents = Number(service.precoEmCentavos ?? service.precoCentavos ?? service.priceInCents);
  if (Number.isSafeInteger(cents) && cents > 0) return cents;
  const reais = Number(service.preco ?? service.price);
  if (Number.isFinite(reais) && reais > 0) return Math.round(reais * 100);
  return null;
}

async function handleCreatePix(
  request: IncomingMessage,
  response: ServerResponse,
  config: ApiConfig,
  firestore: Firestore,
) {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith('Bearer ')) {
    sendJson(response, 401, { error: 'Sessão Firebase ausente.' });
    return;
  }
  const decoded = await getAuth().verifyIdToken(authorization.slice('Bearer '.length));
  const payload = await readJson(request);
  const bookingId = typeof payload.agendamentoId === 'string' ? payload.agendamentoId : '';
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(bookingId)) {
    sendJson(response, 400, { error: 'Identificador de agendamento inválido.' });
    return;
  }

  const bookingRef = firestore.collection('agendamentos').doc(bookingId);
  const bookingSnap = await bookingRef.get();
  if (!bookingSnap.exists) {
    sendJson(response, 404, { error: 'Agendamento não encontrado.' });
    return;
  }
  const booking = bookingSnap.data() as JsonMap;
  if (booking.clienteId !== decoded.uid) {
    sendJson(response, 403, { error: 'Este agendamento não pertence à sua conta.' });
    return;
  }
  const paymentRef = firestore.collection('pagamentos').doc(`mp_${bookingId}`);
  const hasCreditChoice = Object.prototype.hasOwnProperty.call(payload, 'creditoAgendamentoId');
  const requestedCreditId = payload.creditoAgendamentoId;
  if (
    hasCreditChoice &&
    requestedCreditId !== null &&
    (typeof requestedCreditId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestedCreditId))
  ) {
    sendJson(response, 400, { error: 'Identificador de crédito inválido.' });
    return;
  }
  const creditSourceId = hasCreditChoice
    ? typeof requestedCreditId === 'string'
      ? requestedCreditId
      : null
    : typeof booking.creditoAgendamentoOrigemId === 'string'
      ? booking.creditoAgendamentoOrigemId
      : null;
  const creditRef = creditSourceId
    ? firestore.collection('agendamentos').doc(creditSourceId)
    : null;
  const reservaExpiraEm = asExpirationDate(booking.reservaExpiraEm);
  if (reservaExpiraEm && reservaExpiraEm.getTime() <= Date.now()) {
    const expiredPaymentSnapshot = await paymentRef.get();
    const expiredPayment = expiredPaymentSnapshot.data() as JsonMap | undefined;
    if (expiredPayment) {
      await refreshPaymentIfExpired(firestore, expiredPayment, config.accessToken);
    }
    const refreshedPaymentSnapshot = await paymentRef.get();
    const refreshedPayment = refreshedPaymentSnapshot.data() as JsonMap | undefined;
    if (refreshedPayment?.status === 'pago') {
      sendJson(response, 200, {
        dados: {
          agendamentoId: bookingId,
          pagamentoId: refreshedPayment.id,
          status: 'pago',
          valorEmCentavos: refreshedPayment.valorEmCentavos,
          expiraEm: refreshedPayment.expiraEmIso ?? refreshedPayment.expiraEm,
        },
      });
      return;
    }
    await releaseExpiredBooking(firestore, bookingId);
    sendJson(response, 409, {
      error: 'O prazo do Pix terminou. Escolha novamente um horário disponível.',
      code: 'reserva_pix_expirada',
    });
    return;
  }
  if (booking.status !== 'pendente' || booking.metodoPagamento !== 'pix') {
    sendJson(response, 409, { error: 'O agendamento não está aguardando pagamento via Pix.' });
    return;
  }

  const serviceSnap = await firestore.collection('servicos').doc(String(booking.servicoId)).get();
  if (!serviceSnap.exists) {
    sendJson(response, 409, { error: 'O serviço não está disponível para cobrança.' });
    return;
  }
  const service = serviceSnap.data() as JsonMap;
  if (service.active === false || service.ativo === false) {
    sendJson(response, 409, { error: 'O serviço foi desativado.' });
    return;
  }
  const totalInCents = getServicePriceInCents(service);
  if (!totalInCents) {
    sendJson(response, 409, { error: 'O preço do serviço precisa ser revisado no catálogo.' });
    return;
  }
  const amountInCents = getServiceSignalInCents(service, totalInCents);
  if (!amountInCents || amountInCents > totalInCents) {
    sendJson(response, 409, {
      error: 'O valor do sinal do serviço precisa ser revisado no catálogo.',
    });
    return;
  }
  if (
    booking.valorTotalEmCentavos !== totalInCents ||
    booking.valorSinalEmCentavos !== amountInCents
  ) {
    sendJson(response, 409, {
      error: 'O preço do agendamento mudou. Atualize a seleção e solicite um novo agendamento.',
    });
    return;
  }
  const profileSnap = await firestore.collection('clientes').doc(decoded.uid).get();
  const profile = profileSnap.data() as JsonMap | undefined;
  const payerEmail =
    (typeof profile?.email === 'string' && profile.email.trim()) || decoded.email || '';
  if (!payerEmail) {
    sendJson(response, 422, { error: 'Adicione um e-mail válido ao seu perfil para gerar o Pix.' });
    return;
  }
  const payerCpf = typeof profile?.cpf === 'string' ? normalizarCpf(profile.cpf) : '';
  if (!validarCpf(payerCpf)) {
    sendJson(response, 422, {
      error: 'Complete o CPF no seu perfil para gerar o Pix pelo Mercado Pago.',
      code: 'perfil_cpf_ausente',
    });
    return;
  }

  const now = new Date();
  let existingPaymentSnapshot = await paymentRef.get();
  let existingPaymentData = existingPaymentSnapshot.data() as JsonMap | undefined;
  const existingActiveCharge = existingPaymentData?.dadosCobranca as JsonMap | undefined;
  const existingCreditSourceId =
    typeof existingPaymentData?.creditoAgendamentoOrigemId === 'string'
      ? existingPaymentData.creditoAgendamentoOrigemId
      : null;
  const requestedCreditDiffers = existingCreditSourceId !== creditSourceId;
  const hasActivePix = Boolean(
    existingPaymentData &&
    existingActiveCharge?.codigoPixCopiaECola &&
    !['pago', 'recusado', 'cancelado', 'expirado'].includes(String(existingPaymentData.status)),
  );

  if (hasActivePix && requestedCreditDiffers && existingPaymentData) {
    const mercadoPagoPaymentId = existingPaymentData.mercadoPagoPaymentId;
    if (typeof mercadoPagoPaymentId !== 'string' || !mercadoPagoPaymentId) {
      sendJson(response, 409, {
        error: 'Não foi possível confirmar o Pix anterior para cancelá-lo. Tente novamente.',
        code: 'pix_anterior_sem_id_provedor',
      });
      return;
    }

    let cancellation: MercadoPagoPixResponse;
    try {
      cancellation = await cancelMercadoPagoPayment(mercadoPagoPaymentId, config.accessToken);
    } catch {
      try {
        cancellation = await getMercadoPagoPayment(mercadoPagoPaymentId, config.accessToken);
      } catch {
        sendJson(response, 409, {
          error:
            'Não foi possível confirmar o cancelamento do Pix anterior. Ele pode continuar válido; tente novamente.',
          code: 'pix_anterior_cancelamento_nao_confirmado',
        });
        return;
      }
      if (cancellation.status === 'approved') {
        await reconcileProviderPayment(firestore, cancellation);
        const paidPaymentSnapshot = await paymentRef.get();
        const paidPayment = paidPaymentSnapshot.data() as JsonMap | undefined;
        if (paidPayment?.status === 'pago') {
          sendJson(response, 200, {
            dados: {
              agendamentoId: bookingId,
              pagamentoId: paidPayment.id,
              status: 'pago',
              valorEmCentavos: paidPayment.valorEmCentavos,
              valorSinalEmCentavos: paidPayment.valorSinalEmCentavos,
              valorCreditoAplicadoEmCentavos: paidPayment.valorCreditoAplicadoEmCentavos,
              creditoRestanteEmCentavos: paidPayment.creditoRestanteEmCentavos,
            },
          });
          return;
        }
      }
      if (!['cancelled', 'canceled', 'expired', 'rejected'].includes(cancellation.status)) {
        sendJson(response, 409, {
          error:
            'O Pix anterior ainda está válido. Use o código atual ou aguarde a confirmação do cancelamento antes de trocar o crédito.',
          code: 'pix_anterior_ainda_ativo',
        });
        return;
      }
    }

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
          mpStatus: cancellation.status,
        },
        tentativasMercadoPago: [
          ...previousAttempts,
          {
            pagamentoId: mercadoPagoPaymentId,
            status: cancellation.status,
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

    existingPaymentSnapshot = await paymentRef.get();
    existingPaymentData = existingPaymentSnapshot.data() as JsonMap | undefined;
  }

  let expiresAt = asExpirationDate(
    existingPaymentData?.expiraEmIso ?? existingPaymentData?.expiraEm,
  );
  if (!expiresAt) {
    expiresAt = new Date(now.getTime() + TEMPO_RESERVA_PIX_MINUTOS * 60_000);
    await bookingRef.update({ reservaExpiraEm: Timestamp.fromDate(expiresAt) });
  }
  if (
    existingPaymentData &&
    ['cancelado', 'recusado'].includes(String(existingPaymentData.status))
  ) {
    expiresAt = new Date(now.getTime() + TEMPO_RESERVA_PIX_MINUTOS * 60_000);
    await bookingRef.update({ reservaExpiraEm: Timestamp.fromDate(expiresAt) });
  }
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

  if (creditConflict) {
    sendJson(response, 409, {
      error: 'O crédito de sinal selecionado não está mais disponível.',
      code: 'credito_sinal_indisponivel',
    });
    return;
  }

  if (coveredByCredit) {
    sendJson(response, 200, {
      dados: {
        agendamentoId: bookingId,
        pagamentoId: paymentRef.id,
        status: 'pago',
        valorEmCentavos: 0,
        valorSinalEmCentavos: amountInCents,
        valorCreditoAplicadoEmCentavos: creditAppliedInCents,
        creditoRestanteEmCentavos: creditRemainingInCents,
      },
    });
    return;
  }

  if (existingPayment) {
    const existing = existingPayment as JsonMap;
    if (existing.clienteId !== decoded.uid) {
      sendJson(response, 403, { error: 'Cobrança não pertence à sua conta.' });
      return;
    }
    if (existing.status === 'pago') {
      sendJson(response, 200, {
        dados: {
          agendamentoId: bookingId,
          pagamentoId: existing.id,
          status: 'pago',
          valorEmCentavos: existing.valorEmCentavos,
          valorSinalEmCentavos: existing.valorSinalEmCentavos,
          valorCreditoAplicadoEmCentavos: existing.valorCreditoAplicadoEmCentavos,
          creditoRestanteEmCentavos: existing.creditoRestanteEmCentavos,
        },
      });
      return;
    }
    const existingCharge = existing.dadosCobranca as JsonMap | undefined;
    if (
      existingCharge?.codigoPixCopiaECola &&
      existing.status !== 'recusado' &&
      existing.status !== 'cancelado'
    ) {
      sendJson(response, 200, {
        dados: {
          agendamentoId: bookingId,
          pagamentoId: existing.id,
          status: existing.status,
          valorEmCentavos: existing.valorEmCentavos,
          valorSinalEmCentavos: existing.valorSinalEmCentavos,
          valorCreditoAplicadoEmCentavos: existing.valorCreditoAplicadoEmCentavos,
          creditoRestanteEmCentavos: existing.creditoRestanteEmCentavos,
          qrCode: existingCharge.codigoPixCopiaECola,
          qrCodeBase64: existingCharge.qrCodeBase64,
          expiraEm: existing.expiraEmIso,
        },
      });
      return;
    }
    if (existing.statusCriacao !== 'erro') {
      sendJson(response, 409, {
        error: 'Já existe uma tentativa de cobrança para este agendamento.',
      });
      return;
    }
  }

  try {
    const payment = await createMercadoPagoPixPayment(
      {
        bookingId,
        amountInCents: amountToCollectInCents,
        description: `Sinal da reserva - ${String(booking.servicoNome || 'Serviço da clínica')}`,
        payerEmail,
        payerCpf,
        expiresAt,
        idempotencyKey,
        webhookUrl: config.webhookUrl,
      },
      config.accessToken,
    );
    await saveProviderPayment(paymentRef, firestore, payment, amountToCollectInCents);
    const transactionData = payment.point_of_interaction?.transaction_data;
    sendJson(response, 201, {
      dados: {
        agendamentoId: bookingId,
        pagamentoId: paymentRef.id,
        status: mapMercadoPagoStatus(payment.status),
        valorEmCentavos: amountToCollectInCents,
        valorSinalEmCentavos: amountInCents,
        valorCreditoAplicadoEmCentavos: creditAppliedInCents,
        creditoRestanteEmCentavos: creditRemainingInCents,
        qrCode: transactionData?.qr_code,
        qrCodeBase64: transactionData?.qr_code_base64,
        ticketUrl: transactionData?.ticket_url,
        expiraEm: payment.date_of_expiration || expiresAt.toISOString(),
      },
    });
  } catch (error) {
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
    if (error instanceof MercadoPagoRequestError) {
      console.warn('Mercado Pago recusou a cobrança Pix.', {
        status: error.status,
        code: error.providerCode,
        requestId: error.requestId,
      });
      sendJson(response, 502, {
        error: error.message,
        code: error.providerCode,
        requestId: error.requestId,
      });
      return;
    }

    const message = error instanceof Error ? error.message : 'Erro ao gerar Pix.';
    sendJson(response, 502, { error: message });
  }
}

async function saveProviderPayment(
  paymentRef: DocumentReference,
  firestore: Firestore,
  payment: MercadoPagoPixResponse,
  amountInCents: number,
) {
  const transactionData = payment.point_of_interaction?.transaction_data;
  const bookingId = payment.external_reference;
  const bookingRef =
    typeof bookingId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(bookingId)
      ? firestore.collection('agendamentos').doc(bookingId)
      : null;
  await firestore.runTransaction(async (transaction) => {
    const currentSnapshot = await transaction.get(paymentRef);
    const bookingSnapshot = bookingRef ? await transaction.get(bookingRef) : null;
    if (!currentSnapshot.exists) throw new Error('Registro local do pagamento não encontrado.');
    const current = currentSnapshot.data() as JsonMap;
    if (current.mercadoPagoPaymentId && current.mercadoPagoPaymentId !== String(payment.id)) {
      throw new Error('O agendamento já está vinculado a outro pagamento.');
    }
    const currentMercadoPago = (current.mercadoPago || {}) as JsonMap;
    const expiraEmIso = payment.date_of_expiration || String(current.expiraEmIso || '');
    transaction.update(paymentRef, {
      mercadoPagoPaymentId: String(payment.id),
      status: resolvePaymentStatusAfterCreation(
        current.status,
        payment.status,
        current.statusCriacao,
      ),
      statusCriacao: current.statusCriacao === 'criando' ? 'criada' : current.statusCriacao,
      statusDetalhe: payment.status_detail || null,
      qrCode: transactionData?.qr_code || null,
      qrCodeBase64: transactionData?.qr_code_base64 || null,
      ticketUrl: transactionData?.ticket_url || null,
      dadosCobranca: {
        metodo: 'pix',
        ...(transactionData?.qr_code ? { codigoPixCopiaECola: transactionData.qr_code } : {}),
        ...(transactionData?.qr_code_base64
          ? { qrCodeBase64: transactionData.qr_code_base64 }
          : {}),
        ...(transactionData?.ticket_url ? { ticketUrl: transactionData.ticket_url } : {}),
        instrucoes:
          'Copie e cole o código Pix no aplicativo do seu banco. A confirmação é automática após o Mercado Pago aprovar o pagamento.',
      },
      mercadoPago: {
        ...currentMercadoPago,
        externalReference: bookingId || String(current.agendamentoId),
        idempotencyKey: String(current.idempotencyKey || currentMercadoPago.idempotencyKey),
        mpPaymentId: String(payment.id),
        mpStatus: payment.status,
        ...(payment.status_detail ? { mpStatusDetail: payment.status_detail } : {}),
        transactionAmount: payment.transaction_amount,
        liveMode: Boolean(currentMercadoPago.liveMode),
        ...(expiraEmIso ? { dateOfExpiration: expiraEmIso } : {}),
        ...(payment.status === 'approved' ? { dateApproved: new Date().toISOString() } : {}),
        ...(transactionData?.qr_code ? { qrCode: transactionData.qr_code } : {}),
        ...(transactionData?.qr_code_base64
          ? { qrCodeBase64: transactionData.qr_code_base64 }
          : {}),
        ...(transactionData?.ticket_url ? { ticketUrl: transactionData.ticket_url } : {}),
      },
      valorEmCentavos: amountInCents,
      moeda: payment.currency_id,
      expiraEm: expiraEmIso,
      expiraEmIso,
      atualizadoEm: FieldValue.serverTimestamp(),
      updatedAt: new Date().toISOString(),
    });
    const expiration = asExpirationDate(payment.date_of_expiration);
    if (
      bookingRef &&
      bookingSnapshot?.exists &&
      (bookingSnapshot.data() as JsonMap).status === 'pendente' &&
      expiration
    ) {
      transaction.update(bookingRef, {
        reservaExpiraEm: Timestamp.fromDate(expiration),
        updatedAt: new Date().toISOString(),
      });
    }
  });
}

async function reconcileProviderPayment(
  firestore: Firestore,
  providerPayment: MercadoPagoPixResponse,
): Promise<void> {
  const bookingId = providerPayment.external_reference;
  if (!bookingId || !/^[A-Za-z0-9_-]{1,128}$/.test(bookingId)) return;

  const paymentRef = firestore.collection('pagamentos').doc(`mp_${bookingId}`);
  const bookingRef = firestore.collection('agendamentos').doc(bookingId);
  const paymentSnap = await paymentRef.get();
  if (!paymentSnap.exists) return;

  const paymentData = paymentSnap.data() as JsonMap;
  if (!matchesMercadoPagoPayment(paymentData, providerPayment, bookingId)) {
    await paymentRef.update({
      status: 'em_processamento',
      revisaoNecessaria: true,
      atualizadoEm: FieldValue.serverTimestamp(),
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  const status = mapMercadoPagoStatus(providerPayment.status);
  await firestore.runTransaction(async (transaction) => {
    const currentPayment = await transaction.get(paymentRef);
    const bookingSnap = await transaction.get(bookingRef);
    if (!currentPayment.exists || !bookingSnap.exists) return;
    const current = currentPayment.data() as JsonMap;
    if (!matchesMercadoPagoPayment(current, providerPayment, bookingId)) return;
    const booking = bookingSnap.data() as JsonMap;
    const creditRef =
      typeof current.creditoAgendamentoOrigemId === 'string'
        ? firestore.collection('agendamentos').doc(current.creditoAgendamentoOrigemId)
        : null;
    const creditSnapshot = creditRef ? await transaction.get(creditRef) : null;
    const anamneseSnap =
      providerPayment.status === 'approved' && booking.status === 'pendente'
        ? await transaction.get(firestore.collection('anamneses').doc(String(booking.clienteId)))
        : null;
    const anamnese = anamneseSnap?.data() as JsonMap | undefined;
    let creditSettlement: { remaining: number } | null = null;
    if (providerPayment.status === 'approved' && creditRef) {
      const credit = creditSnapshot?.data() as JsonMap | undefined;
      const available = Number(credit?.creditoRestanteEmCentavos ?? credit?.valorSinalEmCentavos);
      const reserved = Number(credit?.creditoReservadoEmCentavos);
      if (
        !creditSnapshot?.exists ||
        credit?.creditoReservadoParaAgendamentoId !== bookingId ||
        !Number.isSafeInteger(available) ||
        !Number.isSafeInteger(reserved) ||
        reserved <= 0 ||
        reserved > available
      ) {
        transaction.update(paymentRef, {
          status: 'revisao_necessaria',
          statusDetalhe: 'credito_sinal_reserva_invalida',
          atualizadoEm: FieldValue.serverTimestamp(),
        });
        return;
      }
      creditSettlement = { remaining: available - reserved };
    }
    const releasesCreditReservation =
      creditRef &&
      creditSnapshot?.exists &&
      (status === 'recusado' || status === 'cancelado') &&
      (creditSnapshot.data() as JsonMap).creditoReservadoParaAgendamentoId === bookingId;
    transaction.update(paymentRef, {
      mercadoPagoPaymentId: String(providerPayment.id),
      status,
      statusCriacao: 'conciliada',
      statusDetalhe: providerPayment.status_detail || null,
      ...(creditSettlement ? { creditoRestanteEmCentavos: creditSettlement.remaining } : {}),
      ...(providerPayment.status === 'approved' ? { pagoEm: new Date().toISOString() } : {}),
      ...(providerPayment.status === 'approved' ? { pagoEmIso: new Date().toISOString() } : {}),
      mercadoPago: {
        ...(current.mercadoPago as JsonMap),
        externalReference: bookingId,
        idempotencyKey: String(
          (current.mercadoPago as JsonMap | undefined)?.idempotencyKey || current.idempotencyKey,
        ),
        mpPaymentId: String(providerPayment.id),
        mpStatus: providerPayment.status,
        ...(providerPayment.status_detail ? { mpStatusDetail: providerPayment.status_detail } : {}),
        transactionAmount: providerPayment.transaction_amount,
        liveMode: Boolean((current.mercadoPago as JsonMap | undefined)?.liveMode),
        ...(providerPayment.date_of_expiration
          ? { dateOfExpiration: providerPayment.date_of_expiration }
          : {}),
        ...(providerPayment.status === 'approved'
          ? { dateApproved: new Date().toISOString() }
          : {}),
      },
      atualizadoEm: FieldValue.serverTimestamp(),
      updatedAt: new Date().toISOString(),
    });
    if (creditRef && creditSettlement) {
      transaction.update(creditRef, {
        creditoRestanteEmCentavos: creditSettlement.remaining,
        sinalDisponivelReagendamento: creditSettlement.remaining > 0,
        sinalTransferidoParaAgendamentoId: bookingId,
        sinalTransferidoEm: new Date().toISOString(),
        creditoReservadoParaAgendamentoId: FieldValue.delete(),
        creditoReservadoEmCentavos: FieldValue.delete(),
        creditoReservadoAte: FieldValue.delete(),
        atualizadoEm: FieldValue.serverTimestamp(),
      });
    } else if (releasesCreditReservation && creditRef) {
      transaction.update(creditRef, {
        creditoReservadoParaAgendamentoId: FieldValue.delete(),
        creditoReservadoEmCentavos: FieldValue.delete(),
        creditoReservadoAte: FieldValue.delete(),
        atualizadoEm: FieldValue.serverTimestamp(),
      });
    }
    if (
      providerPayment.status === 'approved' &&
      booking.clienteId === current.clienteId &&
      booking.status === 'pendente'
    ) {
      const bookingPaymentUpdate = getBookingAfterApprovedSignal(
        booking,
        anamnese,
        typeof current.valorSinalEmCentavos === 'number'
          ? current.valorSinalEmCentavos
          : typeof current.valorEmCentavos === 'number'
            ? current.valorEmCentavos
            : undefined,
        typeof current.valorCreditoAplicadoEmCentavos === 'number'
          ? current.valorCreditoAplicadoEmCentavos
          : undefined,
      );
      transaction.update(bookingRef, {
        cobrancaSinalId: current.id,
        statusPagamento: 'pago',
        sinalPagoConfirmado: true,
        valorSinalPagoEmCentavos: Number(current.valorSinalEmCentavos ?? current.valorEmCentavos),
        pagoEm: FieldValue.serverTimestamp(),
        reservaExpiraEm: FieldValue.delete(),
        ...(bookingPaymentUpdate || {}),
        updatedAt: new Date().toISOString(),
      });
    }
  });
}

async function releaseExpiredBooking(firestore: Firestore, bookingId: string): Promise<boolean> {
  const bookingRef = firestore.collection('agendamentos').doc(bookingId);
  const paymentRef = firestore.collection('pagamentos').doc(`mp_${bookingId}`);
  let released = false;

  await firestore.runTransaction(async (transaction) => {
    const bookingSnapshot = await transaction.get(bookingRef);
    const paymentSnapshot = await transaction.get(paymentRef);
    if (!bookingSnapshot.exists) return;
    const booking = bookingSnapshot.data() as JsonMap;
    const payment = paymentSnapshot.exists ? (paymentSnapshot.data() as JsonMap) : null;
    const creditRef =
      typeof booking.creditoAgendamentoOrigemId === 'string'
        ? firestore.collection('agendamentos').doc(booking.creditoAgendamentoOrigemId)
        : null;
    const creditSnapshot = creditRef ? await transaction.get(creditRef) : null;
    if (
      !shouldReleaseExpiredPixReservation({
        bookingStatus: booking.status,
        reservaExpiraEm: booking.reservaExpiraEm,
        paymentStatus: payment?.status,
        sinalPagoConfirmado: booking.sinalPagoConfirmado,
      })
    ) {
      return;
    }

    const nowIso = new Date().toISOString();
    transaction.update(bookingRef, {
      status: 'cancelado',
      motivoCancelamento: 'reserva_pix_expirada',
      canceladoEm: nowIso,
      reservaExpiraEm: FieldValue.delete(),
      updatedAt: nowIso,
    });
    if (paymentSnapshot.exists && payment?.status !== 'pago') {
      transaction.update(paymentRef, {
        status: 'expirado',
        statusDetalhe: 'reserva_pix_expirada',
        atualizadoEm: FieldValue.serverTimestamp(),
      });
    }
    if (
      creditRef &&
      creditSnapshot?.exists &&
      (creditSnapshot.data() as JsonMap).creditoReservadoParaAgendamentoId === bookingId
    ) {
      transaction.update(creditRef, {
        creditoReservadoParaAgendamentoId: FieldValue.delete(),
        creditoReservadoEmCentavos: FieldValue.delete(),
        creditoReservadoAte: FieldValue.delete(),
        atualizadoEm: FieldValue.serverTimestamp(),
      });
    }
    released = true;
  });
  return released;
}

async function refreshPaymentIfExpired(
  firestore: Firestore,
  payment: JsonMap,
  accessToken: string,
): Promise<void> {
  const expiration = asExpirationDate(payment.expiraEmIso ?? payment.expiraEm);
  const mercadoPago = payment.mercadoPago as JsonMap | undefined;
  const mercadoPagoPaymentId =
    typeof mercadoPago?.mpPaymentId === 'string'
      ? mercadoPago.mpPaymentId
      : payment.mercadoPagoPaymentId;
  if (
    !expiration ||
    expiration.getTime() > Date.now() ||
    typeof mercadoPagoPaymentId !== 'string'
  ) {
    return;
  }
  const providerPayment = await getMercadoPagoPayment(mercadoPagoPaymentId, accessToken);
  await reconcileProviderPayment(firestore, providerPayment);
}

async function handleGetPayment(
  request: IncomingMessage,
  response: ServerResponse,
  config: ApiConfig,
  firestore: Firestore,
  bookingId: string,
) {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith('Bearer ')) {
    sendJson(response, 401, { error: 'Sessão Firebase ausente.' });
    return;
  }
  const decoded = await getAuth().verifyIdToken(authorization.slice('Bearer '.length));
  const paymentSnap = await firestore.collection('pagamentos').doc(`mp_${bookingId}`).get();
  if (!paymentSnap.exists) {
    sendJson(response, 404, { error: 'Pagamento não encontrado.' });
    return;
  }
  let payment = paymentSnap.data() as JsonMap;
  if (payment.clienteId !== decoded.uid) {
    sendJson(response, 403, { error: 'Pagamento não pertence à sua conta.' });
    return;
  }
  const expiration = asExpirationDate(payment.expiraEmIso ?? payment.expiraEm);
  if (expiration && expiration.getTime() <= Date.now()) {
    await refreshPaymentIfExpired(firestore, payment, config.accessToken);
    const refreshedSnapshot = await firestore.collection('pagamentos').doc(`mp_${bookingId}`).get();
    payment = refreshedSnapshot.data() as JsonMap;
    if (payment.status === 'pago') {
      sendJson(response, 200, {
        dados: {
          agendamentoId: bookingId,
          pagamentoId: payment.id,
          status: 'pago',
          valorEmCentavos: payment.valorEmCentavos,
          valorSinalEmCentavos: payment.valorSinalEmCentavos,
          valorCreditoAplicadoEmCentavos: payment.valorCreditoAplicadoEmCentavos,
          creditoRestanteEmCentavos: payment.creditoRestanteEmCentavos,
          expiraEm: payment.expiraEmIso ?? payment.expiraEm,
        },
      });
      return;
    }
    await releaseExpiredBooking(firestore, bookingId);
    sendJson(response, 200, {
      dados: {
        agendamentoId: bookingId,
        pagamentoId: payment.id,
        status: 'expirado',
        valorEmCentavos: payment.valorEmCentavos,
        valorSinalEmCentavos: payment.valorSinalEmCentavos,
        valorCreditoAplicadoEmCentavos: payment.valorCreditoAplicadoEmCentavos,
        creditoRestanteEmCentavos: payment.creditoRestanteEmCentavos,
        expiraEm: payment.expiraEmIso ?? payment.expiraEm,
      },
    });
    return;
  }
  sendJson(response, 200, {
    dados: {
      agendamentoId: bookingId,
      pagamentoId: payment.id,
      status: payment.status,
      valorEmCentavos: payment.valorEmCentavos,
      valorSinalEmCentavos: payment.valorSinalEmCentavos,
      valorCreditoAplicadoEmCentavos: payment.valorCreditoAplicadoEmCentavos,
      creditoRestanteEmCentavos: payment.creditoRestanteEmCentavos,
      qrCode: (payment.dadosCobranca as JsonMap | undefined)?.codigoPixCopiaECola,
      qrCodeBase64: (payment.dadosCobranca as JsonMap | undefined)?.qrCodeBase64,
      expiraEm: payment.expiraEmIso ?? payment.expiraEm,
    },
  });
}

export interface PaymentsApiDependencies {
  webhookEventStore?: WebhookEventStore;
  fetchProviderPayment?: (paymentId: string) => Promise<MercadoPagoPixResponse>;
  reconcilePayment?: (providerPayment: MercadoPagoPixResponse) => Promise<void>;
}

async function handleWebhook(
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

  sendJson(response, resultado.statusCode, resultado.body);
}

export function createPaymentsApi(
  config = createConfig(),
  firestore = initializeFirebaseAdmin(),
  deps?: PaymentsApiDependencies,
) {
  return createServer(async (request, response) => {
    const origin = request.headers.origin;
    if (origin && config.allowedOrigins.has(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
      response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204).end();
      return;
    }

    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    try {
      if (request.method === 'GET' && url.pathname === '/health') {
        sendJson(response, 200, { status: 'ok' });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/payments/pix') {
        await handleCreatePix(request, response, config, firestore);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/webhooks/mercadopago') {
        await handleWebhook(request, response, config, firestore, url, deps);
        return;
      }
      const paymentMatch = url.pathname.match(/^\/api\/payments\/([A-Za-z0-9_-]{1,128})$/);
      if (request.method === 'GET' && paymentMatch?.[1]) {
        await handleGetPayment(request, response, config, firestore, paymentMatch[1]);
        return;
      }
      sendJson(response, 404, { error: 'Rota não encontrada.' });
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
