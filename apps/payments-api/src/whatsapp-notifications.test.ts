import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  buildAdminConfirmationMessage,
  dispatchBookingConfirmedWhatsapp,
  resolveWhatsappRecipients,
} from './whatsapp-notifications.js';

function createMockFirestore(docs: Record<string, Record<string, unknown> | undefined>): Firestore {
  return {
    collection: (collectionName: string) => ({
      doc: (docId: string) => ({
        get: async () => {
          const data = docs[`${collectionName}/${docId}`];
          return {
            exists: Boolean(data),
            data: () => data,
          };
        },
      }),
    }),
  } as unknown as Firestore;
}

describe('whatsapp post-payment notifications', () => {
  afterEach(() => vi.restoreAllMocks());

  it('resolves both client and administrator recipients with normalized phones and idempotency keys', () => {
    const recipients = resolveWhatsappRecipients({
      bookingId: 'ag-123',
      booking: {
        clienteId: 'cli-1',
        clienteNome: 'Maria Silva',
        servicoNome: 'Drenagem Linfática',
        profissionalNome: 'Taís Romagnoli',
        dataHoraInicio: '2026-12-10T14:00:00.000Z',
        valorSinalPagoEmCentavos: 6000,
      },
      clientProfile: {
        nome: 'Maria Silva',
        telefone: '(11) 98765-4321',
        preferenciasContato: { whatsapp: true },
      },
      clinicSettings: {
        whatsapp: '11912345678',
      },
    });

    expect(recipients).toHaveLength(2);
    expect(recipients[0]).toMatchObject({
      role: 'cliente',
      telefone: '5511987654321',
      idempotencyKey: 'ag-123:confirmado:cliente',
    });
    expect(recipients[0]?.mensagem).toContain('Maria Silva');
    expect(recipients[0]?.mensagem).toContain('Drenagem Linfática');

    expect(recipients[1]).toMatchObject({
      role: 'administrador',
      telefone: '5511912345678',
      idempotencyKey: 'ag-123:confirmado:administrador',
    });
    expect(recipients[1]?.mensagem).toContain('Novo agendamento confirmado após pagamento Pix!');
    expect(recipients[1]?.mensagem).toContain('Maria Silva');
    expect(recipients[1]?.mensagem).toContain('R$');
  });

  it('respects client preferenciasContato.whatsapp = false while keeping administrator notification', () => {
    const recipients = resolveWhatsappRecipients({
      bookingId: 'ag-456',
      booking: {
        clienteNome: 'João Souza',
        clienteTelefone: '11999998888',
        servicoNome: 'Massagem Relaxante',
        dataHoraInicio: '2026-12-10T15:00:00.000Z',
      },
      clientProfile: {
        telefone: '11999998888',
        preferenciasContato: { whatsapp: false },
      },
      clinicSettings: {
        whatsapp: '+55 (11) 91234-5678',
      },
    });

    expect(recipients).toHaveLength(1);
    expect(recipients[0]?.role).toBe('administrador');
    expect(recipients[0]?.telefone).toBe('5511912345678');
  });

  it('falls back to booking.clienteTelefone when client profile lacks phone', () => {
    const recipients = resolveWhatsappRecipients({
      bookingId: 'ag-789',
      booking: {
        clienteNome: 'Ana Lima',
        clienteTelefone: '11977776666',
        servicoNome: 'Limpeza de Pele',
        dataHoraInicio: '2026-12-10T16:00:00.000Z',
      },
      clinicSettings: {},
    });

    expect(recipients).toHaveLength(1);
    expect(recipients[0]?.role).toBe('cliente');
    expect(recipients[0]?.telefone).toBe('5511977776666');
  });

  it('skips dispatch without reading Firestore when webhookUrl is not configured', async () => {
    const getSpy = vi.fn();
    const firestore = {
      collection: () => ({ doc: () => ({ get: getSpy }) }),
    } as unknown as Firestore;

    const summary = await dispatchBookingConfirmedWhatsapp(
      firestore,
      'ag-123',
      { clienteId: 'cli-1' },
      { webhookUrl: '' },
    );

    expect(summary).toEqual({
      attempted: 0,
      sent: 0,
      failed: 0,
      skippedReason: 'webhook_not_configured',
    });
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('dispatches webhook POSTs for both client and administrator with secret and idempotency headers', async () => {
    const firestore = createMockFirestore({
      'clientes/cli-1': {
        nome: 'Maria Silva',
        telefone: '11987654321',
        preferenciasContato: { whatsapp: true },
      },
      'configuracoes/geral': {
        whatsapp: '11912345678',
      },
    });
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    const summary = await dispatchBookingConfirmedWhatsapp(
      firestore,
      'ag-123',
      {
        clienteId: 'cli-1',
        clienteNome: 'Maria Silva',
        servicoNome: 'Drenagem Linfática',
        profissionalNome: 'Taís Romagnoli',
        dataHoraInicio: '2026-12-10T14:00:00.000Z',
        valorSinalPagoEmCentavos: 6000,
      },
      {
        webhookUrl: 'https://hooks.exemplo.local/whatsapp',
        webhookSecret: 'segredo-super-privado',
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(summary).toEqual({ attempted: 2, sent: 2, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const firstCall = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(firstCall[0]).toBe('https://hooks.exemplo.local/whatsapp');
    expect(firstCall[1].headers).toMatchObject({
      'Content-Type': 'application/json; charset=utf-8',
      'X-Webhook-Secret': 'segredo-super-privado',
      'X-Idempotency-Key': 'ag-123:confirmado:cliente',
    });
    const firstBody = JSON.parse(String(firstCall[1].body));
    expect(firstBody).toMatchObject({
      evento: 'agendamento_confirmado',
      idempotencyKey: 'ag-123:confirmado:cliente',
      destinatario: 'cliente',
      telefone: '5511987654321',
      agendamento: {
        id: 'ag-123',
        status: 'confirmado',
        servicoNome: 'Drenagem Linfática',
      },
    });

    const secondCall = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    const secondBody = JSON.parse(String(secondCall[1].body));
    expect(secondBody).toMatchObject({
      evento: 'agendamento_confirmado',
      idempotencyKey: 'ag-123:confirmado:administrador',
      destinatario: 'administrador',
      telefone: '5511912345678',
    });
  });

  it('isolates webhook failure per recipient and never logs phone numbers or secrets', async () => {
    const warnLog = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const firestore = createMockFirestore({
      'clientes/cli-1': {
        telefone: '11987654321',
        preferenciasContato: { whatsapp: true },
      },
      'configuracoes/geral': {
        whatsapp: '11912345678',
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('fail', { status: 502 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const summary = await dispatchBookingConfirmedWhatsapp(
      firestore,
      'ag-999',
      {
        clienteId: 'cli-1',
        clienteNome: 'Maria Silva',
        servicoNome: 'Drenagem',
        dataHoraInicio: '2026-12-10T14:00:00.000Z',
      },
      {
        webhookUrl: 'https://hooks.exemplo.local/whatsapp',
        webhookSecret: 'segredo-super-privado',
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(summary).toEqual({ attempted: 2, sent: 1, failed: 1 });
    expect(warnLog).toHaveBeenCalledWith(
      'Falha ao enviar notificação WhatsApp pós-pagamento.',
      expect.objectContaining({
        bookingId: 'ag-999',
        destinatario: 'cliente',
      }),
    );
    const serializedLogs = JSON.stringify(warnLog.mock.calls);
    expect(serializedLogs).not.toContain('987654321');
    expect(serializedLogs).not.toContain('segredo-super-privado');
  });

  it('formats admin confirmation message cleanly', () => {
    const message = buildAdminConfirmationMessage({
      clienteNome: 'Carla Dias',
      servicoNome: 'Massagem Modeladora',
      dataHoraFormatada: '10/12 às 14:00',
      profissionalNome: 'Taís Romagnoli',
      valorSinalEmCentavos: 4500,
    });

    expect(message).toContain('Cliente: Carla Dias');
    expect(message).toContain('Serviço: Massagem Modeladora');
    expect(message).toContain('Profissional: Taís Romagnoli');
    expect(message).toContain('Data/Horário: 10/12 às 14:00');
    expect(message).toContain('Sinal pago:');
  });
});
