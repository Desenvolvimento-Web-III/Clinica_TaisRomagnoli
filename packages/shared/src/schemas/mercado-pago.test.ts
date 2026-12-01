import { describe, it, expect } from 'vitest';
import {
  centavosParaValorMercadoPago,
  valorMercadoPagoParaCentavos,
  mapearStatusMercadoPagoParaDominio,
  mercadoPagoMetadadosSchema,
  transacaoPagamentoSchema,
  creditoSinalSchema,
  mercadoPagoWebhookPayloadSchema,
  eventoWebhookPagamentoSchema,
  parseMercadoPagoSignatureHeader,
  montarManifestoAssinaturaMercadoPago,
  criarPagamentoMercadoPagoInputSchema,
  registrarLiquidacaoSaldoInputSchema,
  type MercadoPagoStatus,
} from './mercado-pago.js';

describe('Modelagem e Contratos Mercado Pago (mercado-pago.ts)', () => {
  describe('conversão monetária centavos <-> Mercado Pago', () => {
    it('converte centavos inteiros para decimal sem imprecisão', () => {
      expect(centavosParaValorMercadoPago(5400)).toBe(54);
      expect(centavosParaValorMercadoPago(5265)).toBe(52.65);
      expect(centavosParaValorMercadoPago(1)).toBe(0.01);
      expect(centavosParaValorMercadoPago(0)).toBe(0);
      expect(centavosParaValorMercadoPago(-500)).toBe(0);
    });

    it('converte valor decimal do Mercado Pago para centavos inteiros', () => {
      expect(valorMercadoPagoParaCentavos(54)).toBe(5400);
      expect(valorMercadoPagoParaCentavos(52.65)).toBe(5265);
      expect(valorMercadoPagoParaCentavos(19.99)).toBe(1999);
      expect(valorMercadoPagoParaCentavos(0)).toBe(0);
      expect(valorMercadoPagoParaCentavos(-10)).toBe(0);
    });
  });

  describe('mapearStatusMercadoPagoParaDominio', () => {
    it('mapeia todos os status oficiais do Mercado Pago para status de domínio', () => {
      const casos: Array<[MercadoPagoStatus, string]> = [
        ['pending', 'pendente'],
        ['in_process', 'em_processamento'],
        ['authorized', 'em_processamento'],
        ['in_mediation', 'em_processamento'],
        ['approved', 'pago'],
        ['rejected', 'recusado'],
        ['cancelled', 'cancelado'],
        ['refunded', 'estornado'],
        ['charged_back', 'estornado'],
      ];

      for (const [mpStatus, esperado] of casos) {
        expect(mapearStatusMercadoPagoParaDominio(mpStatus)).toBe(esperado);
      }
    });
  });

  describe('mercadoPagoMetadadosSchema', () => {
    it('valida metadados completos de pagamento Pix do Mercado Pago', () => {
      const metadados = {
        mpPaymentId: '12345678901',
        externalReference: 'cob-ag-100',
        idempotencyKey: 'idem-cob-ag-100-v1',
        mpStatus: 'pending',
        mpStatusDetail: 'pending_waiting_transfer',
        paymentMethodId: 'pix',
        paymentTypeId: 'bank_transfer',
        installments: 1,
        transactionAmount: 54.0,
        qrCode: '00020126580014BR.GOV.BCB.PIX...',
        qrCodeBase64: 'iVBORw0KGgoAAAANSUhEUg==',
        ticketUrl: 'https://www.mercadopago.com.br/payments/12345678901/ticket',
        dateOfExpiration: '2026-12-01T15:00:00.000-03:00',
        liveMode: false,
      };

      const parsed = mercadoPagoMetadadosSchema.parse(metadados);
      expect(parsed.mpPaymentId).toBe('12345678901');
      expect(parsed.externalReference).toBe('cob-ag-100');
      expect(parsed.installments).toBe(1);
    });

    it('rejeita idempotencyKey muito curta e ticketUrl inválida', () => {
      expect(() =>
        mercadoPagoMetadadosSchema.parse({
          externalReference: 'cob-1',
          idempotencyKey: 'curta',
          mpStatus: 'pending',
          transactionAmount: 54,
          ticketUrl: 'nao-e-url',
        }),
      ).toThrow();
    });
  });

  describe('transacaoPagamentoSchema', () => {
    it('valida tentativa de transação com taxas e valor líquido', () => {
      const tx = {
        id: 'tx-mp-001',
        pagamentoId: 'cob-100',
        clienteId: 'cliente-1',
        agendamentoId: 'ag-100',
        provedor: 'mercado_pago',
        metodoPagamento: 'pix',
        mpPaymentId: '987654321',
        idempotencyKey: 'idem-cob-100-tentativa-1',
        mpStatus: 'approved',
        mpStatusDetail: 'accredited',
        paymentMethodId: 'pix',
        paymentTypeId: 'bank_transfer',
        valorEmCentavos: 5400,
        valorLiquidoEmCentavos: 5347,
        taxaGatewayEmCentavos: 53,
        parcelas: 1,
        liveMode: true,
        criadoEm: '2026-12-01T12:00:00.000Z',
        atualizadoEm: '2026-12-01T12:01:00.000Z',
      };

      const parsed = transacaoPagamentoSchema.parse(tx);
      expect(parsed.valorEmCentavos).toBe(5400);
      expect(parsed.taxaGatewayEmCentavos).toBe(53);
    });
  });

  describe('creditoSinalSchema', () => {
    it('valida crédito gerado por cancelamento no prazo (>= 3h)', () => {
      const credito = {
        id: 'cred-100',
        clienteId: 'cliente-1',
        pagamentoOrigemId: 'cob-100',
        agendamentoOrigemId: 'ag-100',
        valorEmCentavos: 5400,
        status: 'disponivel',
        motivo: 'Cancelamento solicitado com antecedência mínima de 3 horas',
        geradoEm: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
      };

      const parsed = creditoSinalSchema.parse(credito);
      expect(parsed.status).toBe('disponivel');
      expect(parsed.valorEmCentavos).toBe(5400);
    });

    it('rejeita crédito com valor zerado ou negativo', () => {
      expect(() =>
        creditoSinalSchema.parse({
          id: 'cred-invalido',
          clienteId: 'cliente-1',
          pagamentoOrigemId: 'cob-100',
          agendamentoOrigemId: 'ag-100',
          valorEmCentavos: 0,
          status: 'disponivel',
          motivo: 'Teste',
          geradoEm: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        }),
      ).toThrow();
    });
  });

  describe('webhooks e assinatura x-signature do Mercado Pago', () => {
    it('valida payload de webhook convertendo IDs numéricos para string', () => {
      const payload = {
        id: 12345,
        live_mode: true,
        type: 'payment',
        date_created: '2026-12-01T12:00:00Z',
        user_id: 44444,
        api_version: 'v1',
        action: 'payment.updated',
        data: {
          id: 999999999,
        },
      };

      const parsed = mercadoPagoWebhookPayloadSchema.parse(payload);
      expect(parsed.id).toBe('12345');
      expect(parsed.user_id).toBe('44444');
      expect(parsed.data.id).toBe('999999999');
    });

    it('valida registro de idempotência de evento de webhook', () => {
      const evento = {
        id: 'mp-evt-12345',
        provedor: 'mercado_pago',
        mpEventId: '12345',
        mpPaymentId: '999999999',
        requestId: 'req-uuid-001',
        action: 'payment.updated',
        type: 'payment',
        liveMode: true,
        assinaturaValida: true,
        statusProcessamento: 'processado',
        pagamentoId: 'cob-100',
        agendamentoId: 'ag-100',
        recebidoEm: '2026-12-01T12:00:01.000Z',
        processadoEm: '2026-12-01T12:00:02.000Z',
      };

      const parsed = eventoWebhookPagamentoSchema.parse(evento);
      expect(parsed.statusProcessamento).toBe('processado');
    });

    it('faz parse válido do cabeçalho x-signature e monta manifesto oficial', () => {
      const hex64 = 'a'.repeat(64);
      const parsed = parseMercadoPagoSignatureHeader(`ts=1704908010,v1=${hex64}`);
      expect(parsed).toEqual({ ts: '1704908010', v1: hex64 });

      const manifesto = montarManifestoAssinaturaMercadoPago({
        dataId: 'ABC999',
        requestId: 'req-123',
        ts: '1704908010',
      });
      expect(manifesto).toBe('id:abc999;request-id:req-123;ts:1704908010;');
    });

    it('retorna null para cabeçalho x-signature malformado ou incompleto', () => {
      expect(parseMercadoPagoSignatureHeader(undefined)).toBeNull();
      expect(parseMercadoPagoSignatureHeader('')).toBeNull();
      expect(parseMercadoPagoSignatureHeader('ts=abc,v1=123')).toBeNull();
      expect(parseMercadoPagoSignatureHeader('ts=1704908010,v1=curto')).toBeNull();
    });
  });

  describe('criarPagamentoMercadoPagoInputSchema', () => {
    it('aceita criação de pagamento Pix com 1 parcela', () => {
      const parsed = criarPagamentoMercadoPagoInputSchema.parse({
        agendamentoId: 'ag-100',
        tipoCobranca: 'sinal',
        metodoPagamento: 'pix',
        idempotencyKey: 'idem-ag-100-pix-1',
        pagadorEmail: 'cliente@exemplo.com',
        pagadorDocumentoTipo: 'CPF',
        pagadorDocumentoNumero: '12345678901',
      });

      expect(parsed.parcelas).toBe(1);
      expect(parsed.metodoPagamento).toBe('pix');
    });

    it('exige cardToken para pagamento com cartão', () => {
      expect(() =>
        criarPagamentoMercadoPagoInputSchema.parse({
          agendamentoId: 'ag-100',
          metodoPagamento: 'cartao',
          idempotencyKey: 'idem-ag-100-card-1',
        }),
      ).toThrow(/cardToken/);
    });

    it('rejeita Pix com mais de 1 parcela', () => {
      expect(() =>
        criarPagamentoMercadoPagoInputSchema.parse({
          agendamentoId: 'ag-100',
          metodoPagamento: 'pix',
          idempotencyKey: 'idem-ag-100-pix-2',
          parcelas: 3,
        }),
      ).toThrow(/1 parcela/);
    });
  });

  describe('registrarLiquidacaoSaldoInputSchema', () => {
    it('valida liquidação presencial do saldo restante de 70%', () => {
      const parsed = registrarLiquidacaoSaldoInputSchema.parse({
        agendamentoId: 'ag-100',
        metodoPagamento: 'presencial',
        valorPagoEmCentavos: 12600,
        observacoes: 'Saldo pago na recepção após sessão',
      });

      expect(parsed.provedor).toBe('manual_presencial');
      expect(parsed.valorPagoEmCentavos).toBe(12600);
    });
  });
});
