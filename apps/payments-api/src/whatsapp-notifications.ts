import { formatarTelefoneWhatsapp, montarTextoMensagemAssistida } from '@clinica/shared';
import type { Firestore } from 'firebase-admin/firestore';

type JsonMap = Record<string, unknown>;

export type WhatsappRecipientRole = 'cliente' | 'administrador';

export interface WhatsappWebhookConfig {
  webhookUrl?: string;
  webhookSecret?: string;
  fetchImpl?: typeof fetch;
}

export interface WhatsappNotificationPayload {
  role: WhatsappRecipientRole;
  telefone: string;
  mensagem: string;
  idempotencyKey: string;
}

export interface WhatsappDispatchSummary {
  attempted: number;
  sent: number;
  failed: number;
  skippedReason?: 'webhook_not_configured' | 'no_recipients';
}

const WEBHOOK_TIMEOUT_MS = 8_000;

function readNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeWhatsappPhone(value: unknown): string {
  const raw = readNonEmptyString(value);
  if (!raw) return '';
  const formatted = formatarTelefoneWhatsapp(raw);
  return formatted.length >= 10 ? formatted : '';
}

function formatCentsToBrl(cents: unknown): string | undefined {
  if (typeof cents !== 'number' || !Number.isFinite(cents) || cents <= 0) {
    return undefined;
  }
  return (cents / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function isClientWhatsappEnabled(clientProfile: JsonMap | undefined): boolean {
  const preferencias = clientProfile?.preferenciasContato;
  if (!preferencias || typeof preferencias !== 'object' || Array.isArray(preferencias)) {
    return true;
  }
  return (preferencias as JsonMap).whatsapp !== false;
}

export function buildAdminConfirmationMessage(params: {
  clienteNome: string;
  servicoNome: string;
  dataHoraFormatada: string;
  profissionalNome?: string;
  valorSinalEmCentavos?: number;
}): string {
  const profissional = params.profissionalNome ? `\nProfissional: ${params.profissionalNome}` : '';
  const valorSinal = formatCentsToBrl(params.valorSinalEmCentavos);
  const sinalTexto = valorSinal ? `\nSinal pago: ${valorSinal}` : '';

  return (
    `Novo agendamento confirmado após pagamento Pix!\n\n` +
    `Cliente: ${params.clienteNome}\n` +
    `Serviço: ${params.servicoNome}` +
    `${profissional}\n` +
    `Data/Horário: ${params.dataHoraFormatada}` +
    `${sinalTexto}`
  );
}

export function resolveWhatsappRecipients(input: {
  bookingId: string;
  booking: JsonMap;
  clientProfile?: JsonMap;
  clinicSettings?: JsonMap;
}): WhatsappNotificationPayload[] {
  const clienteNome =
    readNonEmptyString(input.booking.clienteNome) ||
    readNonEmptyString(input.clientProfile?.nome) ||
    'Cliente';
  const servicoNome = readNonEmptyString(input.booking.servicoNome) || 'Atendimento';
  const dataHoraInicio = readNonEmptyString(input.booking.dataHoraInicio);
  const profissionalNome = readNonEmptyString(input.booking.profissionalNome) || undefined;
  const valorSinalEmCentavos =
    typeof input.booking.valorSinalPagoEmCentavos === 'number'
      ? input.booking.valorSinalPagoEmCentavos
      : typeof input.booking.valorSinalEmCentavos === 'number'
        ? input.booking.valorSinalEmCentavos
        : undefined;

  const { texto: clientMessage, dataHoraFormatada } = montarTextoMensagemAssistida({
    clienteNome,
    servicoNome,
    dataHoraInicio: dataHoraInicio || new Date().toISOString(),
    profissionalNome,
    tipo: 'confirmacao',
  });

  const recipients: WhatsappNotificationPayload[] = [];

  if (isClientWhatsappEnabled(input.clientProfile)) {
    const clientPhone =
      normalizeWhatsappPhone(input.clientProfile?.telefone) ||
      normalizeWhatsappPhone(input.booking.clienteTelefone);
    if (clientPhone) {
      recipients.push({
        role: 'cliente',
        telefone: clientPhone,
        mensagem: clientMessage,
        idempotencyKey: `${input.bookingId}:confirmado:cliente`,
      });
    }
  }

  const adminPhone = normalizeWhatsappPhone(input.clinicSettings?.whatsapp);
  if (adminPhone) {
    recipients.push({
      role: 'administrador',
      telefone: adminPhone,
      mensagem: buildAdminConfirmationMessage({
        clienteNome,
        servicoNome,
        dataHoraFormatada,
        profissionalNome,
        valorSinalEmCentavos,
      }),
      idempotencyKey: `${input.bookingId}:confirmado:administrador`,
    });
  }

  return recipients;
}

export async function dispatchBookingConfirmedWhatsapp(
  firestore: Firestore,
  bookingId: string,
  booking: JsonMap,
  config: WhatsappWebhookConfig,
): Promise<WhatsappDispatchSummary> {
  const webhookUrl = readNonEmptyString(config.webhookUrl);
  if (!webhookUrl) {
    return {
      attempted: 0,
      sent: 0,
      failed: 0,
      skippedReason: 'webhook_not_configured',
    };
  }

  const clientId = readNonEmptyString(booking.clienteId);
  const [clientSnap, settingsSnap] = await Promise.all([
    clientId ? firestore.collection('clientes').doc(clientId).get() : Promise.resolve(null),
    firestore.collection('configuracoes').doc('geral').get(),
  ]);

  const clientProfile = clientSnap?.exists ? (clientSnap.data() as JsonMap) : undefined;
  const clinicSettings = settingsSnap.exists ? (settingsSnap.data() as JsonMap) : undefined;

  const recipients = resolveWhatsappRecipients({
    bookingId,
    booking,
    clientProfile,
    clinicSettings,
  });

  if (recipients.length === 0) {
    console.warn('Nenhum destinatário WhatsApp válido encontrado para o agendamento confirmado.', {
      bookingId,
    });
    return {
      attempted: 0,
      sent: 0,
      failed: 0,
      skippedReason: 'no_recipients',
    };
  }

  const fetchImpl = config.fetchImpl ?? fetch;
  const secret = readNonEmptyString(config.webhookSecret);
  const sentAt = new Date().toISOString();

  const results = await Promise.allSettled(
    recipients.map(async (recipient) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Idempotency-Key': recipient.idempotencyKey,
      };
      if (secret) {
        headers['X-Webhook-Secret'] = secret;
      }

      const response = await fetchImpl(webhookUrl, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        body: JSON.stringify({
          evento: 'agendamento_confirmado',
          idempotencyKey: recipient.idempotencyKey,
          destinatario: recipient.role,
          telefone: recipient.telefone,
          mensagem: recipient.mensagem,
          agendamento: {
            id: bookingId,
            status: 'confirmado',
            servicoNome: readNonEmptyString(booking.servicoNome),
            profissionalNome: readNonEmptyString(booking.profissionalNome) || undefined,
            dataHoraInicio: readNonEmptyString(booking.dataHoraInicio),
            clienteNome:
              readNonEmptyString(booking.clienteNome) || readNonEmptyString(clientProfile?.nome),
          },
          enviadoEm: sentAt,
        }),
      });

      if (!response.ok) {
        throw new Error(`Webhook respondeu com status HTTP ${response.status}.`);
      }
    }),
  );

  let sent = 0;
  let failed = 0;
  results.forEach((result, index) => {
    const recipient = recipients[index];
    if (result.status === 'fulfilled') {
      sent += 1;
      return;
    }
    failed += 1;
    console.warn('Falha ao enviar notificação WhatsApp pós-pagamento.', {
      bookingId,
      destinatario: recipient?.role,
      erro: result.reason instanceof Error ? result.reason.message : 'Erro desconhecido',
    });
  });

  return {
    attempted: recipients.length,
    sent,
    failed,
  };
}
