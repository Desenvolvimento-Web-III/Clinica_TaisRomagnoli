import { z } from 'zod';
import { metodoPagamentoSchema } from './agendamento.js';

/**
 * Classificação financeira da cobrança no ciclo de vida do agendamento.
 * - `sinal`: cobrança obrigatória de 30% para reserva de horário pelo cliente.
 * - `saldo_restante`: liquidação dos 70% restantes no dia do atendimento.
 * - `valor_integral`: liquidação total em uma única operação (ex.: atendimento presencial sem sinal).
 */
export const tipoCobrancaPagamentoSchema = z.enum(['sinal', 'saldo_restante', 'valor_integral']);

export type TipoCobrancaPagamento = z.infer<typeof tipoCobrancaPagamentoSchema>;

/**
 * Origem/provedor responsável pelo processamento financeiro da cobrança.
 */
export const provedorPagamentoSchema = z.enum(['mercado_pago', 'manual_presencial', 'simulado']);

export type ProvedorPagamento = z.infer<typeof provedorPagamentoSchema>;

/**
 * Status oficiais retornados pela API de Pagamentos do Mercado Pago (`GET /v1/payments/{id}`).
 */
export const mercadoPagoStatusSchema = z.enum([
  'pending',
  'approved',
  'authorized',
  'in_process',
  'in_mediation',
  'rejected',
  'cancelled',
  'refunded',
  'charged_back',
]);

export type MercadoPagoStatus = z.infer<typeof mercadoPagoStatusSchema>;

/**
 * Tipos de meio de pagamento reconhecidos pela API do Mercado Pago (`payment_type_id`).
 */
export const mercadoPagoPaymentTypeIdSchema = z.enum([
  'bank_transfer',
  'credit_card',
  'debit_card',
  'ticket',
  'account_money',
  'prepaid_card',
]);

export type MercadoPagoPaymentTypeId = z.infer<typeof mercadoPagoPaymentTypeIdSchema>;

/**
 * Status de domínio da clínica para cobranças/pagamentos.
 * Mantém retrocompatibilidade com os estados iniciais e inclui os estados exigidos
 * pela conciliação do Mercado Pago e pela regra de crédito para reagendamento (sem estorno em dinheiro).
 */
export const statusPagamentoDominioSchema = z.enum([
  'pendente',
  'em_processamento',
  'pago',
  'recusado',
  'cancelado',
  'expirado',
  'credito_disponivel',
  'credito_utilizado',
  'retido',
  'estornado',
]);

export type StatusPagamentoDominio = z.infer<typeof statusPagamentoDominioSchema>;

/**
 * Converte um valor inteiro em centavos para o formato decimal esperado pelo campo
 * `transaction_amount` da API do Mercado Pago, sem imprecisão de ponto flutuante.
 */
export function centavosParaValorMercadoPago(valorEmCentavos: number): number {
  if (!Number.isFinite(valorEmCentavos) || valorEmCentavos <= 0) {
    return 0;
  }
  return Math.round(valorEmCentavos) / 100;
}

/**
 * Converte um valor monetário decimal retornado pela API do Mercado Pago (`transaction_amount`)
 * para inteiro em centavos usado no domínio da clínica.
 */
export function valorMercadoPagoParaCentavos(valorDecimal: number): number {
  if (!Number.isFinite(valorDecimal) || valorDecimal <= 0) {
    return 0;
  }
  return Math.round(valorDecimal * 100);
}

/**
 * Mapeia deterministicamente o status oficial do Mercado Pago para o status interno de domínio.
 */
export function mapearStatusMercadoPagoParaDominio(
  mpStatus: MercadoPagoStatus,
): StatusPagamentoDominio {
  switch (mpStatus) {
    case 'pending':
      return 'pendente';
    case 'in_process':
    case 'authorized':
    case 'in_mediation':
      return 'em_processamento';
    case 'approved':
      return 'pago';
    case 'rejected':
      return 'recusado';
    case 'cancelled':
      return 'cancelado';
    case 'refunded':
    case 'charged_back':
      return 'estornado';
  }
}

/**
 * Metadados estruturados de conciliação e rastreamento de um pagamento no Mercado Pago.
 * Nunca armazena segredos (`MP_ACCESS_TOKEN`), PAN completo ou CVV de cartão.
 */
export const mercadoPagoMetadadosSchema = z.object({
  mpPaymentId: z.string().min(1).optional(),
  mpPreferenceId: z.string().min(1).optional(),
  mpMerchantOrderId: z.string().min(1).optional(),
  externalReference: z.string().min(1),
  idempotencyKey: z.string().min(8).max(128),
  mpStatus: mercadoPagoStatusSchema,
  mpStatusDetail: z.string().min(1).max(120).optional(),
  paymentMethodId: z.string().min(1).max(60).optional(),
  paymentTypeId: mercadoPagoPaymentTypeIdSchema.optional(),
  installments: z.number().int().min(1).max(24).default(1),
  transactionAmount: z.number().nonnegative(),
  netReceivedAmount: z.number().nonnegative().optional(),
  feeAmount: z.number().nonnegative().optional(),
  qrCode: z.string().optional(),
  qrCodeBase64: z.string().optional(),
  ticketUrl: z.string().url('URL de comprovante/boleto do Mercado Pago inválida.').optional(),
  dateOfExpiration: z.string().optional(),
  dateApproved: z.string().optional(),
  liveMode: z.boolean().default(false),
});

export type MercadoPagoMetadados = z.infer<typeof mercadoPagoMetadadosSchema>;

/**
 * Registro imutável de tentativa/transação individual na subcoleção
 * `/pagamentos/{pagamentoId}/transacoes/{transacaoId}` para conciliação administrativa.
 */
export const transacaoPagamentoSchema = z.object({
  id: z.string().min(1),
  pagamentoId: z.string().min(1),
  clienteId: z.string().min(1),
  agendamentoId: z.string().min(1).optional(),
  provedor: provedorPagamentoSchema,
  metodoPagamento: metodoPagamentoSchema,
  mpPaymentId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(8).max(128),
  mpStatus: mercadoPagoStatusSchema.optional(),
  mpStatusDetail: z.string().max(120).optional(),
  paymentMethodId: z.string().max(60).optional(),
  paymentTypeId: mercadoPagoPaymentTypeIdSchema.optional(),
  valorEmCentavos: z.number().int().positive(),
  valorLiquidoEmCentavos: z.number().int().nonnegative().optional(),
  taxaGatewayEmCentavos: z.number().int().nonnegative().optional(),
  parcelas: z.number().int().min(1).max(24).default(1),
  liveMode: z.boolean().default(false),
  criadoEm: z.string(),
  atualizadoEm: z.string(),
});

export type TransacaoPagamento = z.infer<typeof transacaoPagamentoSchema>;

/**
 * Status do crédito de sinal gerado quando o cliente cancela com antecedência >= 3 horas.
 */
export const statusCreditoSinalSchema = z.enum([
  'disponivel',
  'utilizado',
  'expirado',
  'cancelado',
]);

export type StatusCreditoSinal = z.infer<typeof statusCreditoSinalSchema>;

/**
 * Registro na coleção `/creditos_sinal/{creditoId}` que garante o reaproveitamento único
 * do sinal de 30% em reagendamento, conforme regra de produto (sem estorno em dinheiro).
 */
export const creditoSinalSchema = z.object({
  id: z.string().min(1),
  clienteId: z.string().min(1),
  pagamentoOrigemId: z.string().min(1),
  agendamentoOrigemId: z.string().min(1),
  agendamentoDestinoId: z.string().min(1).optional(),
  valorEmCentavos: z.number().int().positive(),
  status: statusCreditoSinalSchema,
  motivo: z.string().min(1).max(300),
  geradoEm: z.string(),
  utilizadoEm: z.string().optional(),
  expiraEm: z.string().optional(),
  updatedAt: z.string(),
});

export type CreditoSinal = z.infer<typeof creditoSinalSchema>;

/**
 * Payload oficial recebido no endpoint de Webhooks do Mercado Pago (Payments notifications).
 */
export const mercadoPagoWebhookPayloadSchema = z.object({
  id: z.union([z.string().min(1), z.number().int().positive()]).transform(String),
  live_mode: z.boolean(),
  type: z.string().min(1),
  date_created: z.string().min(1),
  user_id: z
    .union([z.string().min(1), z.number().int().nonnegative()])
    .transform(String)
    .optional(),
  api_version: z.string().min(1).optional(),
  action: z.string().min(1),
  data: z.object({
    id: z.union([z.string().min(1), z.number().int().positive()]).transform(String),
  }),
});

export type MercadoPagoWebhookPayload = z.infer<typeof mercadoPagoWebhookPayloadSchema>;

/**
 * Status interno de processamento de eventos de webhook em `/webhooks_pagamento/{eventoId}`.
 */
export const statusProcessamentoWebhookSchema = z.enum([
  'recebido',
  'processado',
  'ignorado',
  'erro',
]);

export type StatusProcessamentoWebhook = z.infer<typeof statusProcessamentoWebhookSchema>;

/**
 * Documento de idempotência e trilha técnica salvo em `/webhooks_pagamento/{eventoId}`.
 */
export const eventoWebhookPagamentoSchema = z.object({
  id: z.string().min(1),
  provedor: z.literal('mercado_pago'),
  mpEventId: z.string().min(1),
  mpPaymentId: z.string().min(1),
  requestId: z.string().min(1),
  action: z.string().min(1),
  type: z.string().min(1),
  liveMode: z.boolean(),
  assinaturaValida: z.boolean(),
  statusProcessamento: statusProcessamentoWebhookSchema,
  pagamentoId: z.string().min(1).optional(),
  agendamentoId: z.string().min(1).optional(),
  erroDetalhes: z.string().max(500).optional(),
  recebidoEm: z.string(),
  processadoEm: z.string().optional(),
});

export type EventoWebhookPagamento = z.infer<typeof eventoWebhookPagamentoSchema>;

/**
 * Estrutura extraída do cabeçalho `x-signature` do Mercado Pago (`ts=<unix>,v1=<hmac_hex>`).
 */
export const mercadoPagoSignatureHeaderSchema = z.object({
  ts: z.string().regex(/^\d+$/, 'Timestamp ts da assinatura Mercado Pago inválido.'),
  v1: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/, 'Assinatura HMAC v1 deve conter 64 caracteres hexadecimais.'),
});

export type MercadoPagoSignatureHeader = z.infer<typeof mercadoPagoSignatureHeaderSchema>;

/**
 * Faz o parse seguro do cabeçalho `x-signature` enviado pelo Mercado Pago.
 * Retorna `null` se o cabeçalho estiver malformado ou incompleto.
 */
export function parseMercadoPagoSignatureHeader(
  headerValue: string | null | undefined,
): MercadoPagoSignatureHeader | null {
  if (!headerValue || typeof headerValue !== 'string') {
    return null;
  }

  const parts = headerValue.split(',').map((part) => part.trim());
  let ts: string | undefined;
  let v1: string | undefined;

  for (const part of parts) {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex === -1) continue;
    const key = part.slice(0, separatorIndex).trim();
    const value = part.slice(separatorIndex + 1).trim();
    if (key === 'ts') ts = value;
    if (key === 'v1') v1 = value;
  }

  const parsed = mercadoPagoSignatureHeaderSchema.safeParse({ ts, v1 });
  return parsed.success ? parsed.data : null;
}

/**
 * Monta a string de manifesto oficial do Mercado Pago usada no cálculo HMAC-SHA256
 * com `MP_WEBHOOK_SECRET` no backend confiável.
 * Formato oficial: `id:<dataId>;request-id:<requestId>;ts:<ts>;`
 */
export function montarManifestoAssinaturaMercadoPago(params: {
  dataId: string;
  requestId: string;
  ts: string;
}): string {
  return `id:${params.dataId.trim().toLowerCase()};request-id:${params.requestId.trim()};ts:${params.ts.trim()};`;
}

/**
 * Input para criação de pagamento via Mercado Pago pelo backend confiável.
 * Nunca aceita `valorTotalEmCentavos` como fonte autoritativa para cliente comum — o backend
 * consulta o catálogo oficial de `/servicos/{servicoId}`.
 * Para cartão, recebe exclusivamente o `cardToken` tokenizado no navegador via SDK Mercado Pago.
 */
export const criarPagamentoMercadoPagoInputSchema = z
  .object({
    agendamentoId: z.string().min(1, 'ID do agendamento é obrigatório.'),
    tipoCobranca: tipoCobrancaPagamentoSchema.default('sinal'),
    metodoPagamento: metodoPagamentoSchema,
    idempotencyKey: z
      .string()
      .min(8, 'Chave de idempotência deve ter no mínimo 8 caracteres.')
      .max(128, 'Chave de idempotência não pode exceder 128 caracteres.'),
    parcelas: z.number().int().min(1).max(12).default(1),
    cardToken: z.string().min(10).optional(),
    paymentMethodId: z.string().min(1).max(60).optional(),
    issuerId: z.string().min(1).max(40).optional(),
    pagadorEmail: z.string().email('E-mail do pagador inválido.').optional(),
    pagadorDocumentoTipo: z.enum(['CPF', 'CNPJ']).optional(),
    pagadorDocumentoNumero: z
      .string()
      .regex(/^\d{11,14}$/, 'Documento deve conter apenas 11 (CPF) ou 14 (CNPJ) dígitos.')
      .optional(),
    creditoSinalId: z.string().min(1).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.metodoPagamento === 'cartao' && !data.cardToken) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['cardToken'],
        message: 'Pagamentos com cartão exigem tokenização via SDK do Mercado Pago (cardToken).',
      });
    }
    if (data.metodoPagamento === 'pix' && data.parcelas !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['parcelas'],
        message: 'Pagamentos via Pix devem possuir exatamente 1 parcela.',
      });
    }
  });

export type CriarPagamentoMercadoPagoInput = z.infer<typeof criarPagamentoMercadoPagoInputSchema>;

/**
 * Input administrativo para liquidação do saldo restante (70%) no dia do atendimento
 * ou registro de pagamento presencial sem sinal.
 */
export const registrarLiquidacaoSaldoInputSchema = z.object({
  agendamentoId: z.string().min(1, 'ID do agendamento é obrigatório.'),
  metodoPagamento: metodoPagamentoSchema,
  provedor: provedorPagamentoSchema.default('manual_presencial'),
  valorPagoEmCentavos: z
    .number()
    .int('O valor pago deve ser um número inteiro em centavos.')
    .positive('O valor pago deve ser maior que zero.'),
  mpPaymentId: z.string().min(1).optional(),
  observacoes: z.string().max(500).optional(),
});

export type RegistrarLiquidacaoSaldoInput = z.infer<typeof registrarLiquidacaoSaldoInputSchema>;
