import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { normalizarCpf, TEMPO_RESERVA_PIX_MINUTOS, validarCpf } from '@clinica/shared';
import { getAuth } from 'firebase-admin/auth';
import {
  FieldValue,
  getFirestore,
  Timestamp,
  type DocumentReference,
  type Firestore,
} from 'firebase-admin/firestore';
import {
  createMercadoPagoPixPayment,
  getMercadoPagoPayment,
  mapMercadoPagoStatus,
  MercadoPagoRequestError,
  verifyMercadoPagoWebhookSignature,
  type MercadoPagoPixResponse,
} from './mercado-pago.js';
import { getServiceSignalInCents } from './pricing.js';
import { getBookingAfterApprovedSignal } from './booking-settlement.js';
import { calculateSignalCreditApplication } from './signal-credit.js';
import {
  canMarkPaymentCreationAsFailed,
  getExpirationTimeMillis,
  matchesMercadoPagoPayment,
  resolvePaymentStatusAfterCreation,
  shouldReleaseExpiredPixReservation,
} from './payment-reconciliation.js';

type JsonMap = Record<string, unknown>;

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
  const credentials = rawCredentials
    ? (JSON.parse(rawCredentials.replace(/\\n/g, '\n')) as {
        project_id: string;
        client_email: string;
        private_key: string;
      })
    : null;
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

function getDataId(url: URL, body: JsonMap): string | null {
  const id = url.searchParams.get('data.id') ?? (body.data as JsonMap | undefined)?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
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
  const creditSourceId =
    typeof booking.creditoAgendamentoOrigemId === 'string'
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
          expiraEm: refreshedPayment.expiraEm,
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
  const existingPaymentSnapshot = await paymentRef.get();
  const existingPaymentData = existingPaymentSnapshot.data() as JsonMap | undefined;
  let expiresAt = asExpirationDate(existingPaymentData?.expiraEm);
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
    const existingData = existing.exists ? (existing.data() as JsonMap) : null;
    if (existing.exists) {
      if (
        existingData?.status === 'pago' ||
        (existingData?.qrCode &&
          !['recusado', 'cancelado', 'erro'].includes(String(existingData.status)))
      ) {
        existingPayment = existingData;
        amountToCollectInCents = Number(existingData.valorEmCentavos ?? amountInCents);
        creditAppliedInCents = Number(existingData.valorCreditoAplicadoEmCentavos ?? 0);
        return;
      }
      if (existingData?.status === 'erro')
        idempotencyKey = String(existingData.idempotencyKey || idempotencyKey);
    }

    if (creditRef && !creditSnapshot?.exists) {
      creditConflict = true;
      return;
    }

    let credit: JsonMap | null = null;
    if (creditRef && creditSnapshot?.exists) {
      credit = creditSnapshot.data() as JsonMap;
      const reservationUntil = asExpirationDate(credit.creditoReservadoAte);
      const reservedFor = credit.creditoReservadoParaAgendamentoId;
      if (
        credit.clienteId !== decoded.uid ||
        credit.status !== 'cancelado' ||
        credit.classificacaoCancelamento !== 'no_prazo' ||
        credit.sinalRetido !== false ||
        credit.sinalPagoConfirmado !== true ||
        credit.sinalDisponivelReagendamento !== true ||
        (typeof reservedFor === 'string' &&
          reservedFor !== bookingId &&
          reservationUntil &&
          reservationUntil.getTime() > now.getTime())
      ) {
        creditConflict = true;
        return;
      }
      const available = Number(credit.creditoRestanteEmCentavos ?? credit.valorSinalEmCentavos);
      if (!Number.isSafeInteger(available) || available <= 0) {
        creditConflict = true;
        return;
      }
      const applied =
        reservedFor === bookingId && Number.isSafeInteger(credit.creditoReservadoEmCentavos)
          ? Math.min(amountInCents, Number(credit.creditoReservadoEmCentavos))
          : calculateSignalCreditApplication(amountInCents, available).appliedInCents;
      creditAppliedInCents = applied;
      amountToCollectInCents = amountInCents - applied;
      creditRemainingInCents = available - applied;
      coveredByCredit = amountToCollectInCents === 0;
      if (coveredByCredit) {
        const bookingSnapshot = await transaction.get(bookingRef);
        const anamneseSnapshot = await transaction.get(
          firestore.collection('anamneses').doc(String(booking.clienteId)),
        );
        if (!bookingSnapshot.exists) {
          creditConflict = true;
          return;
        }
        const bookingData = bookingSnapshot.data() as JsonMap;
        const bookingPaymentUpdate = getBookingAfterApprovedSignal(
          bookingData,
          anamneseSnapshot.data() as JsonMap | undefined,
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
          statusPagamento: 'pago',
          valorSinalPagoEmCentavos: amountInCents,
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
          valorCreditoAplicadoEmCentavos: applied,
          creditoRestanteEmCentavos: creditRemainingInCents,
          creditoAgendamentoOrigemId: creditSourceId,
          moeda: 'BRL',
          criadoEm: FieldValue.serverTimestamp(),
          pagoEm: FieldValue.serverTimestamp(),
          atualizadoEm: FieldValue.serverTimestamp(),
        });
        return;
      }
    }

    if (creditRef && credit && creditAppliedInCents > 0) {
      transaction.update(creditRef, {
        creditoReservadoParaAgendamentoId: bookingId,
        creditoReservadoEmCentavos: creditAppliedInCents,
        creditoReservadoAte: expiresAt.toISOString(),
        atualizadoEm: FieldValue.serverTimestamp(),
      });
    }
    if (existing.exists) {
      transaction.set(paymentRef, {
        ...existingData,
        status: 'criando',
        valorEmCentavos: amountToCollectInCents,
        valorSinalEmCentavos: amountInCents,
        valorCreditoAplicadoEmCentavos: creditAppliedInCents,
        creditoAgendamentoOrigemId: creditAppliedInCents ? creditSourceId : null,
        idempotencyKey,
        expiraEm: expiresAt.toISOString(),
        atualizadoEm: FieldValue.serverTimestamp(),
        ...(existingData?.status === 'recusado' || existingData?.status === 'cancelado'
          ? {
              mercadoPagoPaymentId: FieldValue.delete(),
              qrCode: FieldValue.delete(),
              qrCodeBase64: FieldValue.delete(),
              ticketUrl: FieldValue.delete(),
            }
          : {}),
      });
      return;
    }
    transaction.create(paymentRef, {
      id: paymentRef.id,
      agendamentoId: bookingId,
      clienteId: decoded.uid,
      servicoId: booking.servicoId,
      metodoPagamento: 'pix',
      status: 'criando',
      valorEmCentavos: amountToCollectInCents,
      valorSinalEmCentavos: amountInCents,
      valorCreditoAplicadoEmCentavos: creditAppliedInCents,
      creditoAgendamentoOrigemId: creditAppliedInCents ? creditSourceId : null,
      moeda: 'BRL',
      idempotencyKey,
      criadoEm: FieldValue.serverTimestamp(),
      expiraEm: expiresAt.toISOString(),
    });
  });

  if (creditConflict) {
    sendJson(response, 409, {
      error: 'O crédito de sinal já foi utilizado, está reservado ou não está disponível.',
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
          valorEmCentavos: existing.valorEmCentavos ?? 0,
          valorSinalEmCentavos: existing.valorSinalEmCentavos ?? amountInCents,
          valorCreditoAplicadoEmCentavos: existing.valorCreditoAplicadoEmCentavos ?? amountInCents,
          creditoRestanteEmCentavos: existing.creditoRestanteEmCentavos ?? 0,
        },
      });
      return;
    }
    if (existing.qrCode && existing.status !== 'recusado' && existing.status !== 'cancelado') {
      sendJson(response, 200, {
        dados: {
          agendamentoId: bookingId,
          pagamentoId: existing.id,
          status: existing.status,
          valorEmCentavos: existing.valorEmCentavos,
          valorSinalEmCentavos: existing.valorSinalEmCentavos ?? amountInCents,
          valorCreditoAplicadoEmCentavos: existing.valorCreditoAplicadoEmCentavos ?? 0,
          qrCode: existing.qrCode,
          qrCodeBase64: existing.qrCodeBase64,
          expiraEm: existing.expiraEm,
        },
      });
      return;
    }
    if (existing.status !== 'erro') {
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
        qrCode: transactionData?.qr_code,
        qrCodeBase64: transactionData?.qr_code_base64,
        ticketUrl: transactionData?.ticket_url,
        expiraEm: payment.date_of_expiration || expiresAt.toISOString(),
      },
    });
  } catch (error) {
    await firestore.runTransaction(async (transaction) => {
      const current = await transaction.get(paymentRef);
      if (current.exists && canMarkPaymentCreationAsFailed((current.data() as JsonMap).status)) {
        transaction.update(paymentRef, {
          status: 'erro',
          atualizadoEm: FieldValue.serverTimestamp(),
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
    transaction.update(paymentRef, {
      mercadoPagoPaymentId: String(payment.id),
      status: resolvePaymentStatusAfterCreation(current.status, payment.status),
      statusDetalhe: payment.status_detail || null,
      qrCode: transactionData?.qr_code || null,
      qrCodeBase64: transactionData?.qr_code_base64 || null,
      ticketUrl: transactionData?.ticket_url || null,
      valorEmCentavos: amountInCents,
      moeda: payment.currency_id,
      expiraEm: payment.date_of_expiration || null,
      atualizadoEm: FieldValue.serverTimestamp(),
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
      status: 'revisao_necessaria',
      atualizadoEm: FieldValue.serverTimestamp(),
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
    let creditSettlement: { remaining: number; reserved: number } | null = null;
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
      creditSettlement = { remaining: available - reserved, reserved };
    }
    const releasesCreditReservation =
      creditRef &&
      creditSnapshot?.exists &&
      (status === 'recusado' || status === 'cancelado') &&
      (creditSnapshot.data() as JsonMap).creditoReservadoParaAgendamentoId === bookingId;
    transaction.update(paymentRef, {
      mercadoPagoPaymentId: String(providerPayment.id),
      status,
      statusDetalhe: providerPayment.status_detail || null,
      ...(creditSettlement ? { creditoRestanteEmCentavos: creditSettlement.remaining } : {}),
      pagoEm: providerPayment.status === 'approved' ? FieldValue.serverTimestamp() : null,
      atualizadoEm: FieldValue.serverTimestamp(),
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
    if (providerPayment.status === 'approved') {
      if (booking.clienteId === current.clienteId && booking.status === 'pendente') {
        const bookingPaymentUpdate = getBookingAfterApprovedSignal(booking, anamnese);
        transaction.update(bookingRef, {
          cobrancaSinalId: current.id,
          statusPagamento: 'pago',
          valorSinalPagoEmCentavos: Number(current.valorSinalEmCentavos ?? current.valorEmCentavos),
          pagoEm: FieldValue.serverTimestamp(),
          reservaExpiraEm: FieldValue.delete(),
          ...(bookingPaymentUpdate || {}),
          updatedAt: new Date().toISOString(),
        });
      }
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
        status: 'cancelado',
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
  const expiration = asExpirationDate(payment.expiraEm);
  if (
    !expiration ||
    expiration.getTime() > Date.now() ||
    typeof payment.mercadoPagoPaymentId !== 'string'
  ) {
    return;
  }
  const providerPayment = await getMercadoPagoPayment(payment.mercadoPagoPaymentId, accessToken);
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
  const expiration = asExpirationDate(payment.expiraEm);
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
          expiraEm: payment.expiraEm,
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
        expiraEm: payment.expiraEm,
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
      qrCode: payment.qrCode,
      qrCodeBase64: payment.qrCodeBase64,
      expiraEm: payment.expiraEm,
    },
  });
}

async function handleWebhook(
  request: IncomingMessage,
  response: ServerResponse,
  config: ApiConfig,
  firestore: Firestore,
  url: URL,
) {
  const body = await readJson(request);
  const dataId = getDataId(url, body);
  if (
    !verifyMercadoPagoWebhookSignature({
      signature:
        typeof request.headers['x-signature'] === 'string'
          ? request.headers['x-signature']
          : undefined,
      requestId:
        typeof request.headers['x-request-id'] === 'string'
          ? request.headers['x-request-id']
          : undefined,
      dataId: dataId || undefined,
      secret: config.webhookSecret,
    })
  ) {
    sendJson(response, 401, { error: 'Assinatura do webhook inválida.' });
    return;
  }
  if (body.type !== 'payment' || !dataId) {
    sendJson(response, 200, { ok: true });
    return;
  }

  const providerPayment = await getMercadoPagoPayment(dataId, config.accessToken);
  await reconcileProviderPayment(firestore, providerPayment);
  sendJson(response, 200, { ok: true });
}

export function createPaymentsApi(config = createConfig(), firestore = initializeFirebaseAdmin()) {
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
        await handleWebhook(request, response, config, firestore, url);
        return;
      }
      const paymentMatch = url.pathname.match(/^\/api\/payments\/([A-Za-z0-9_-]{1,128})$/);
      if (request.method === 'GET' && paymentMatch?.[1]) {
        await handleGetPayment(request, response, config, firestore, paymentMatch[1]);
        return;
      }
      sendJson(response, 404, { error: 'Rota não encontrada.' });
    } catch (error) {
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
