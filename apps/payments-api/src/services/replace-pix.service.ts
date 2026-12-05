import { type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { type ApiConfig } from '../config/env.js';
import { type JsonMap } from '../models/types.js';
import {
  cancelMercadoPagoPayment,
  getMercadoPagoPayment,
  type MercadoPagoPixResponse,
} from '../models/mercado-pago.model.js';
import { reconcileProviderPayment } from '../models/payment.model.js';
import { cancelReplacedPixCharge } from '../models/pix-charge.model.js';
import { reply, type HttpResult } from '../views/http.view.js';

interface ReplaceActivePixParams {
  firestore: Firestore;
  config: ApiConfig;
  bookingId: string;
  bookingRef: DocumentReference;
  paymentRef: DocumentReference;
  existingPaymentData: JsonMap;
  existingCreditSourceId: string | null;
}

/** Cancela o Pix ativo antes de trocar o crédito. Retorna uma resposta quando o fluxo deve parar. */
export async function replaceActivePix({
  firestore,
  config,
  bookingId,
  bookingRef,
  paymentRef,
  existingPaymentData,
  existingCreditSourceId,
}: ReplaceActivePixParams): Promise<HttpResult | null> {
  const mercadoPagoPaymentId = existingPaymentData.mercadoPagoPaymentId;
  if (typeof mercadoPagoPaymentId !== 'string' || !mercadoPagoPaymentId) {
    return reply(409, {
      error: 'Não foi possível confirmar o Pix anterior para cancelá-lo. Tente novamente.',
      code: 'pix_anterior_sem_id_provedor',
    });
  }

  let cancellation: MercadoPagoPixResponse;
  try {
    cancellation = await cancelMercadoPagoPayment(mercadoPagoPaymentId, config.accessToken);
  } catch {
    try {
      cancellation = await getMercadoPagoPayment(mercadoPagoPaymentId, config.accessToken);
    } catch {
      return reply(409, {
        error:
          'Não foi possível confirmar o cancelamento do Pix anterior. Ele pode continuar válido; tente novamente.',
        code: 'pix_anterior_cancelamento_nao_confirmado',
      });
    }
    if (cancellation.status === 'approved') {
      await reconcileProviderPayment(firestore, cancellation);
      const paidPaymentSnapshot = await paymentRef.get();
      const paidPayment = paidPaymentSnapshot.data() as JsonMap | undefined;
      if (paidPayment?.status === 'pago') {
        return reply(200, {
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
      }
    }
    if (!['cancelled', 'canceled', 'expired', 'rejected'].includes(cancellation.status)) {
      return reply(409, {
        error:
          'O Pix anterior ainda está válido. Use o código atual ou aguarde a confirmação do cancelamento antes de trocar o crédito.',
        code: 'pix_anterior_ainda_ativo',
      });
    }
  }

  await cancelReplacedPixCharge({
    firestore,
    bookingId,
    bookingRef,
    paymentRef,
    mercadoPagoPaymentId,
    providerStatus: cancellation.status,
    existingCreditSourceId,
  });
  return null;
}
