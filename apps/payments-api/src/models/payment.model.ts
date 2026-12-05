import {
  FieldValue,
  Timestamp,
  type DocumentReference,
  type Firestore,
} from 'firebase-admin/firestore';
import { type JsonMap } from './types.js';
import { mapMercadoPagoStatus, type MercadoPagoPixResponse } from './mercado-pago.model.js';
import { getBookingAfterApprovedSignal } from './booking-settlement.model.js';
import {
  matchesMercadoPagoPayment,
  resolvePaymentStatusAfterCreation,
  shouldReleaseExpiredPixReservation,
  asExpirationDate,
} from './payment-reconciliation.model.js';

export async function saveProviderPayment(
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

export async function reconcileProviderPayment(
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

export async function releaseExpiredBooking(
  firestore: Firestore,
  bookingId: string,
): Promise<boolean> {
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
