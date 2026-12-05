import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIGURACAO_HORARIOS_PADRAO } from '@clinica/shared';
import type { AddressInfo } from 'node:net';
import type { Firestore } from 'firebase-admin/firestore';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { AuthTokenVerifier } from '../src/middlewares/auth-middleware.js';
import {
  atualizarStatusAgendamento,
  cancelarAgendamentoExistente,
} from '../src/modules/agendamentos/agendamentos-service.js';
import { registrarLiberacaoMedicaService } from '../src/modules/anamnese/anamnese-service.js';
import { DocumentoLiberacaoStorage } from '../src/modules/anamnese/documento-storage.js';
import { createCoolifyApi } from '../src/coolify-availability-api.js';

const ALLOWED_ORIGIN = 'https://clinica.kndevs.tech';
const fakeFirestore = {} as Firestore;
let server: ReturnType<typeof createCoolifyApi> | undefined;

function verifierFor(claims: Partial<DecodedIdToken>): AuthTokenVerifier {
  return {
    verifyIdToken: vi.fn().mockResolvedValue({
      uid: 'user-1',
      ...claims,
    } as DecodedIdToken),
  } as unknown as AuthTokenVerifier;
}

async function startServer(overrides: Parameters<typeof createCoolifyApi>[0] = {}) {
  server = createCoolifyApi({
    firestore: fakeFirestore,
    authVerifier: verifierFor({ role: 'admin', admin: true }),
    ...overrides,
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) =>
      server?.close((error) => (error ? reject(error) : resolve())),
    );
  }
  server = undefined;
});

describe('Coolify API de disponibilidade', () => {
  it('atualiza liberação médica para administradora autenticada e registra auditoria', async () => {
    const ficha = { clienteId: 'cliente-1', liberacaoMedicaAprovada: true } as never;
    const updateMedicalRelease = vi
      .fn<typeof registrarLiberacaoMedicaService>()
      .mockResolvedValue(ficha);
    const writeAudit = vi.fn().mockResolvedValue(undefined);
    const baseUrl = await startServer({ updateMedicalRelease, writeAudit });

    const response = await fetch(`${baseUrl}/atualizarLiberacaoMedica`, {
      method: 'POST',
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: 'Bearer admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ clienteId: 'cliente-1', aprovada: true }),
    });
    const body = (await response.json()) as { sucesso: boolean; dados: typeof ficha };

    expect(response.status).toBe(200);
    expect(body).toEqual({
      sucesso: true,
      mensagem: 'Liberação médica atualizada com sucesso.',
      dados: ficha,
    });
    expect(updateMedicalRelease).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { clienteId: 'cliente-1', aprovada: true },
        usuarioAutenticado: expect.objectContaining({ uid: 'user-1', isAdmin: true }),
      }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        acao: 'anamnese.liberacao_medica_atualizada',
        recursoId: 'cliente-1',
      }),
    );
  });

  it('notifica o cliente quando a administradora exige liberação médica', async () => {
    const ficha = { clienteId: 'cliente-1', exigeLiberacaoMedica: true } as never;
    const updateMedicalRelease = vi
      .fn<typeof registrarLiberacaoMedicaService>()
      .mockResolvedValue(ficha);
    const notifyMedicalReleaseRequested = vi.fn().mockResolvedValue(undefined);
    const baseUrl = await startServer({ updateMedicalRelease, notifyMedicalReleaseRequested });

    const response = await fetch(`${baseUrl}/atualizarLiberacaoMedica`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        clienteId: 'cliente-1',
        aprovada: false,
        exigeLiberacaoMedica: true,
        observacoes: 'Anexe o atestado antes de agendar.',
      }),
    });

    expect(response.status).toBe(200);
    expect(notifyMedicalReleaseRequested).toHaveBeenCalledWith({
      clienteId: 'cliente-1',
      mensagem: 'Anexe o atestado antes de agendar.',
    });
  });

  it('nega atualização de liberação médica para cliente e não chama o serviço', async () => {
    const updateMedicalRelease = vi.fn<typeof registrarLiberacaoMedicaService>();
    const baseUrl = await startServer({
      authVerifier: verifierFor({ role: 'client', admin: false }),
      updateMedicalRelease,
    });

    const response = await fetch(`${baseUrl}/atualizarLiberacaoMedica`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer cliente-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ clienteId: 'cliente-1', aprovada: true }),
    });

    expect(response.status).toBe(403);
    expect(updateMedicalRelease).not.toHaveBeenCalled();
  });

  it.each(['/solicitarAgendamento', '/alterarAgendamento'])(
    'exige login para POST %s',
    async (path) => {
      const base = await startServer();
      const resposta = await fetch(base + path, { method: 'POST', body: '{}' });
      expect(resposta.status).toBe(401);
    },
  );

  it('cancela para cliente autenticado aplicando o serviço de domínio e registra auditoria', async () => {
    const cancelled = { id: 'ag-1', status: 'cancelado' } as never;
    const cancelAppointment = vi
      .fn<typeof cancelarAgendamentoExistente>()
      .mockResolvedValue(cancelled);
    const writeAudit = vi.fn().mockResolvedValue(undefined);
    const baseUrl = await startServer({
      authVerifier: verifierFor({ email: 'cliente@example.com', role: 'client' }),
      cancelAppointment,
      writeAudit,
    });

    const response = await fetch(`${baseUrl}/cancelarAgendamento`, {
      method: 'POST',
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: 'Bearer cliente-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ agendamentoId: 'ag-1', motivo: 'Imprevisto' }),
    });
    const body = (await response.json()) as { dados: { status: string } };

    expect(response.status).toBe(200);
    expect(body.dados.status).toBe('cancelado');
    expect(cancelAppointment).toHaveBeenCalledOnce();
    expect(cancelAppointment.mock.calls[0]?.[1]).toMatchObject({ uid: 'user-1', isAdmin: false });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ acao: 'agendamento.cancelado', recursoId: 'ag-1' }),
    );
  });

  it('responde ao preflight CORS para a origem da clínica e o método POST', async () => {
    const baseUrl = await startServer();

    const response = await fetch(`${baseUrl}/atualizarStatusAgendamento`, {
      method: 'OPTIONS',
      headers: {
        Origin: ALLOWED_ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
    expect(response.headers.get('access-control-allow-methods')).toContain('GET');
    expect(response.headers.get('access-control-allow-headers')).toContain('Authorization');
  });

  it('consulta indicadores pela rota Coolify para uma administradora e encaminha os filtros', async () => {
    const painel = { dataReferencia: '2026-11-16' };
    const getAdminPanelIndicators = vi.fn().mockResolvedValue(painel);
    const getClinicSchedule = vi.fn().mockResolvedValue(CONFIGURACAO_HORARIOS_PADRAO);
    const baseUrl = await startServer({ getAdminPanelIndicators, getClinicSchedule });

    const response = await fetch(
      `${baseUrl}/obterPainelIndicadoresAdmin?dataReferencia=2026-11-16&mesReferencia=2026-11&criterioMinimoRecorrencia=3`,
      {
        headers: {
          Origin: ALLOWED_ORIGIN,
          Authorization: 'Bearer admin-token',
        },
      },
    );
    const body = (await response.json()) as { sucesso: boolean; dados: typeof painel };

    expect(response.status).toBe(200);
    expect(body).toEqual({ sucesso: true, dados: painel });
    expect(getAdminPanelIndicators).toHaveBeenCalledWith(
      fakeFirestore,
      expect.objectContaining({
        dataReferencia: '2026-11-16',
        mesReferencia: '2026-11',
        criterioMinimoRecorrencia: 3,
        configuracaoHorarios: CONFIGURACAO_HORARIOS_PADRAO,
      }),
    );
  });

  it('nega acesso aos indicadores para usuários sem permissão administrativa', async () => {
    const getAdminPanelIndicators = vi.fn();
    const baseUrl = await startServer({
      authVerifier: verifierFor({ role: 'client', admin: false }),
      getAdminPanelIndicators,
    });

    const response = await fetch(`${baseUrl}/obterPainelIndicadoresAdmin`, {
      headers: { Authorization: 'Bearer cliente-token' },
    });

    expect(response.status).toBe(403);
    expect(getAdminPanelIndicators).not.toHaveBeenCalled();
  });

  it('nega clientes e não chama o serviço de atualização', async () => {
    const updateAppointmentStatus = vi.fn<typeof atualizarStatusAgendamento>();
    const baseUrl = await startServer({
      authVerifier: verifierFor({ role: 'client', admin: false }),
      updateAppointmentStatus,
    });

    const response = await fetch(`${baseUrl}/atualizarStatusAgendamento`, {
      method: 'POST',
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: 'Bearer cliente-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ agendamentoId: 'ag-1', novoStatus: 'confirmado' }),
    });

    expect(response.status).toBe(403);
    expect(updateAppointmentStatus).not.toHaveBeenCalled();
  });

  it('atualiza o status para administradora autenticada e registra auditoria', async () => {
    const agendamentoAtualizado = {
      id: 'ag-1',
      status: 'confirmado',
    } as unknown as Awaited<ReturnType<typeof atualizarStatusAgendamento>>;
    const updateAppointmentStatus = vi
      .fn<typeof atualizarStatusAgendamento>()
      .mockResolvedValue(agendamentoAtualizado);
    const writeAudit = vi.fn().mockResolvedValue(undefined);
    const baseUrl = await startServer({
      authVerifier: verifierFor({ role: 'admin', admin: true }),
      updateAppointmentStatus,
      writeAudit,
    });

    const response = await fetch(`${baseUrl}/atualizarStatusAgendamento`, {
      method: 'POST',
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: 'Bearer admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        agendamentoId: 'ag-1',
        novoStatus: 'confirmado',
        observacoes: 'Confirmado pela administradora',
      }),
    });
    const body = (await response.json()) as { dados: { status: string } };

    expect(response.status).toBe(200);
    expect(body.dados.status).toBe('confirmado');
    expect(updateAppointmentStatus).toHaveBeenCalledOnce();
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        acao: 'agendamento.status_atualizado',
        recursoId: 'ag-1',
        dadosAfetados: {
          status: 'confirmado',
          observacoes: 'Confirmado pela administradora',
        },
      }),
    );
  });
});

describe('documento de liberação médica no servidor', () => {
  const pdf = Buffer.from('%PDF-1.7 teste');
  let pasta = '';

  afterEach(async () => {
    if (pasta) await rm(pasta, { recursive: true, force: true });
    pasta = '';
  });

  const notificar = vi.fn().mockResolvedValue(undefined);

  async function iniciar(falharRegistro = false, adminCadastrada = false) {
    pasta = await mkdtemp(join(tmpdir(), 'docs-'));
    let atual: Record<string, unknown> | undefined;
    const baseUrl = await startServer({
      authVerifier: verifierFor({ role: 'client', admin: false }),
      documentStorage: new DocumentoLiberacaoStorage(pasta),
      isRegisteredAdmin: async () => adminCadastrada,
      notifyMedicalDocumentReceived: notificar,
      registerMedicalDocument: async (input, caminhoStorage) => {
        if (falharRegistro) throw new Error('falha');
        const caminhoAnterior = atual?.['caminhoStorage'] as string | undefined;
        const documento = { ...input, caminhoStorage, enviadoEm: '2026-12-05T12:00:00.000Z' };
        atual = documento;
        return { documento, caminhoAnterior };
      },
      findMedicalDocument: async () => atual as never,
    });
    const enviar = (corpo: Buffer, clienteId = 'user-1') =>
      fetch(
        `${baseUrl}/enviarDocumentoLiberacaoMedica?clienteId=${clienteId}&nomeArquivo=atestado.pdf`,
        {
          method: 'POST',
          headers: { Authorization: 'Bearer t', 'Content-Type': 'application/pdf' },
          body: new Uint8Array(corpo),
        },
      );
    const baixar = (clienteId = 'user-1') =>
      fetch(`${baseUrl}/baixarDocumentoLiberacaoMedica?clienteId=${clienteId}`, {
        headers: { Authorization: 'Bearer t' },
      });
    return { enviar, baixar };
  }

  it('salva, substitui sem acumular e devolve o arquivo ao dono', async () => {
    const { enviar, baixar } = await iniciar();
    expect((await enviar(pdf)).status).toBe(200);
    expect((await enviar(pdf)).status).toBe(200);
    expect(await readdir(join(pasta, 'user-1'))).toHaveLength(1);
    const resposta = await baixar();
    expect(resposta.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await resposta.arrayBuffer())).toEqual(pdf);
  });

  it('notifica a administradora quando o cliente envia o documento', async () => {
    notificar.mockClear();
    const { enviar } = await iniciar();
    await enviar(pdf);
    expect(notificar).toHaveBeenCalledWith({ clienteId: 'user-1' });
  });

  it('permite à administradora cadastrada em admins abrir ficha de cliente', async () => {
    const { enviar, baixar } = await iniciar(false, true);
    expect((await enviar(pdf, 'outro')).status).toBe(200);
    expect((await baixar('outro')).status).toBe(200);
  });

  it('nega envio e leitura de ficha de outra pessoa', async () => {
    const { enviar, baixar } = await iniciar();
    expect((await enviar(pdf, 'outro')).status).toBe(403);
    expect((await baixar('outro')).status).toBe(403);
  });

  it('recusa conteúdo falso e arquivo acima de 10 MB', async () => {
    const { enviar } = await iniciar();
    expect((await enviar(Buffer.from('<html>'))).status).toBe(400);
    expect((await enviar(Buffer.alloc(10 * 1024 * 1024 + 1))).status).toBe(413);
  });

  it('não deixa arquivo órfão quando o registro falha', async () => {
    const { enviar } = await iniciar(true);
    expect((await enviar(pdf)).status).toBe(500);
    expect(await readdir(join(pasta, 'user-1'))).toHaveLength(0);
  });
});
