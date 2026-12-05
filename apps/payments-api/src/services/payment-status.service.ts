import { type DecodedIdToken } from 'firebase-admin/auth';
import { type Firestore } from 'firebase-admin/firestore';
import { type ApiConfig } from '../config/env.js';
import { type JsonMap } from '../models/types.js';
import { getMercadoPagoPayment } from '../models/mercado-pago.model.js';
import { asExpirationDate } from '../models/payment-reconciliation.model.js';
import { reconcileProviderPayment, releaseExpiredBooking } from '../models/payment.model.js';
import { reply, type HttpResult } from '../views/http.view.js';

export async function refreshPaymentIfExpired(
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

export async function getPaymentStatus(
  decoded: DecodedIdToken,
  config: ApiConfig,
  firestore: Firestore,
  bookingId: string,
): Promise<HttpResult> {
  const paymentSnap = await firestore.collection('pagamentos').doc(`mp_${bookingId}`).get();
  if (!paymentSnap.exists) {
    return reply(404, { error: 'Pagamento não encontrado.' });
  }
  let payment = paymentSnap.data() as JsonMap;
  if (payment.clienteId !== decoded.uid) {
    return reply(403, { error: 'Pagamento não pertence à sua conta.' });
  }
  const expiration = asExpirationDate(payment.expiraEmIso ?? payment.expiraEm);
  if (expiration && expiration.getTime() <= Date.now()) {
    await refreshPaymentIfExpired(firestore, payment, config.accessToken);
    const refreshedSnapshot = await firestore.collection('pagamentos').doc(`mp_${bookingId}`).get();
    payment = refreshedSnapshot.data() as JsonMap;
    if (payment.status === 'pago') {
      return reply(200, {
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
    }
    await releaseExpiredBooking(firestore, bookingId);
    return reply(200, {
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
  }
  return reply(200, {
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
