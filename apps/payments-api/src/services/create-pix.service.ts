import { getServicePriceInCents, getServiceSignalInCents } from '../models/pricing.model.js';
import { normalizarCpf, TEMPO_RESERVA_PIX_MINUTOS, validarCpf } from '@clinica/shared';
import { type DecodedIdToken } from 'firebase-admin/auth';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { type ApiConfig } from '../config/env.js';
import { type JsonMap } from '../models/types.js';
import {
  createMercadoPagoPixPayment,
  mapMercadoPagoStatus,
  MercadoPagoRequestError,
} from '../models/mercado-pago.model.js';
import { asExpirationDate } from '../models/payment-reconciliation.model.js';
import { saveProviderPayment, releaseExpiredBooking } from '../models/payment.model.js';
import { reservePixCharge, markPaymentCreationFailed } from '../models/pix-charge.model.js';
import { reply, type HttpResult } from '../views/http.view.js';
import { refreshPaymentIfExpired } from './payment-status.service.js';
import { replaceActivePix } from './replace-pix.service.js';

export async function createPix(
  decoded: DecodedIdToken,
  payload: JsonMap,
  config: ApiConfig,
  firestore: Firestore,
): Promise<HttpResult> {
  const bookingId = typeof payload.agendamentoId === 'string' ? payload.agendamentoId : '';
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(bookingId)) {
    return reply(400, { error: 'Identificador de agendamento inválido.' });
  }

  const bookingRef = firestore.collection('agendamentos').doc(bookingId);
  const bookingSnap = await bookingRef.get();
  if (!bookingSnap.exists) {
    return reply(404, { error: 'Agendamento não encontrado.' });
  }
  const booking = bookingSnap.data() as JsonMap;
  if (booking.clienteId !== decoded.uid) {
    return reply(403, { error: 'Este agendamento não pertence à sua conta.' });
  }
  const paymentRef = firestore.collection('pagamentos').doc(`mp_${bookingId}`);
  const hasCreditChoice = Object.prototype.hasOwnProperty.call(payload, 'creditoAgendamentoId');
  const requestedCreditId = payload.creditoAgendamentoId;
  if (
    hasCreditChoice &&
    requestedCreditId !== null &&
    (typeof requestedCreditId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestedCreditId))
  ) {
    return reply(400, { error: 'Identificador de crédito inválido.' });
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
      return reply(200, {
        dados: {
          agendamentoId: bookingId,
          pagamentoId: refreshedPayment.id,
          status: 'pago',
          valorEmCentavos: refreshedPayment.valorEmCentavos,
          expiraEm: refreshedPayment.expiraEmIso ?? refreshedPayment.expiraEm,
        },
      });
    }
    await releaseExpiredBooking(firestore, bookingId);
    return reply(409, {
      error: 'O prazo do Pix terminou. Escolha novamente um horário disponível.',
      code: 'reserva_pix_expirada',
    });
  }
  if (booking.status !== 'pendente' || booking.metodoPagamento !== 'pix') {
    return reply(409, { error: 'O agendamento não está aguardando pagamento via Pix.' });
  }

  const serviceSnap = await firestore.collection('servicos').doc(String(booking.servicoId)).get();
  if (!serviceSnap.exists) {
    return reply(409, { error: 'O serviço não está disponível para cobrança.' });
  }
  const service = serviceSnap.data() as JsonMap;
  if (service.active === false || service.ativo === false) {
    return reply(409, { error: 'O serviço foi desativado.' });
  }
  const totalInCents = getServicePriceInCents(service);
  if (!totalInCents) {
    return reply(409, { error: 'O preço do serviço precisa ser revisado no catálogo.' });
  }
  const amountInCents = getServiceSignalInCents(service, totalInCents);
  if (!amountInCents || amountInCents > totalInCents) {
    return reply(409, {
      error: 'O valor do sinal do serviço precisa ser revisado no catálogo.',
    });
  }
  if (
    booking.valorTotalEmCentavos !== totalInCents ||
    booking.valorSinalEmCentavos !== amountInCents
  ) {
    return reply(409, {
      error: 'O preço do agendamento mudou. Atualize a seleção e solicite um novo agendamento.',
    });
  }
  const profileSnap = await firestore.collection('clientes').doc(decoded.uid).get();
  const profile = profileSnap.data() as JsonMap | undefined;
  const payerEmail =
    (typeof profile?.email === 'string' && profile.email.trim()) || decoded.email || '';
  if (!payerEmail) {
    return reply(422, { error: 'Adicione um e-mail válido ao seu perfil para gerar o Pix.' });
  }
  const payerCpf = typeof profile?.cpf === 'string' ? normalizarCpf(profile.cpf) : '';
  if (!validarCpf(payerCpf)) {
    return reply(422, {
      error: 'Complete o CPF no seu perfil para gerar o Pix pelo Mercado Pago.',
      code: 'perfil_cpf_ausente',
    });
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
    const interrupted = await replaceActivePix({
      firestore,
      config,
      bookingId,
      bookingRef,
      paymentRef,
      existingPaymentData,
      existingCreditSourceId,
    });
    if (interrupted) return interrupted;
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
  const {
    idempotencyKey,
    existingPayment,
    amountToCollectInCents,
    creditAppliedInCents,
    creditRemainingInCents,
    coveredByCredit,
    creditConflict,
  } = await reservePixCharge({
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
  });

  if (creditConflict) {
    return reply(409, {
      error: 'O crédito de sinal selecionado não está mais disponível.',
      code: 'credito_sinal_indisponivel',
    });
  }

  if (coveredByCredit) {
    return reply(200, {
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
  }

  if (existingPayment) {
    const existing = existingPayment as JsonMap;
    if (existing.clienteId !== decoded.uid) {
      return reply(403, { error: 'Cobrança não pertence à sua conta.' });
    }
    if (existing.status === 'pago') {
      return reply(200, {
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
    }
    const existingCharge = existing.dadosCobranca as JsonMap | undefined;
    if (
      existingCharge?.codigoPixCopiaECola &&
      existing.status !== 'recusado' &&
      existing.status !== 'cancelado'
    ) {
      return reply(200, {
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
    }
    if (existing.statusCriacao !== 'erro') {
      return reply(409, {
        error: 'Já existe uma tentativa de cobrança para este agendamento.',
      });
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
    return reply(201, {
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
    await markPaymentCreationFailed(firestore, paymentRef);
    if (error instanceof MercadoPagoRequestError) {
      console.warn('Mercado Pago recusou a cobrança Pix.', {
        status: error.status,
        code: error.providerCode,
        requestId: error.requestId,
      });
      return reply(502, {
        error: error.message,
        code: error.providerCode,
        requestId: error.requestId,
      });
    }

    const message = error instanceof Error ? error.message : 'Erro ao gerar Pix.';
    return reply(502, { error: message });
  }
}
