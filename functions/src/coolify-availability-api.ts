import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { getAuth } from 'firebase-admin/auth';
import { cert, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  AuthError,
  exigirAdministrador,
  extrairUsuarioAutenticado,
  type AuthTokenVerifier,
} from './middlewares/auth-middleware.js';
import { FirestoreAnamneseRepository } from './modules/anamnese/anamnese-repository.js';
import {
  AnamneseBusinessError,
  salvarFichaAnamneseService,
  registrarLiberacaoMedicaService,
} from './modules/anamnese/anamnese-service.js';
import {
  conteudoCorresponde,
  DocumentoLiberacaoStorage,
  MAX_DOCUMENTO_BYTES,
} from './modules/anamnese/documento-storage.js';
import { FirestoreAuditoriaRepository } from './modules/auditoria/auditoria-repository.js';
import { registrarAuditoria } from './modules/auditoria/auditoria-service.js';
import { FirestoreAgendamentosRepository } from './modules/agendamentos/agendamentos-repository.js';
import {
  AgendamentoBusinessError,
  solicitarNovoAgendamento,
  alterarAgendamentoExistente,
  cancelarAgendamentoExistente as cancelarAgendamentoService,
  atualizarStatusAgendamento as atualizarStatusAgendamentoService,
} from './modules/agendamentos/agendamentos-service.js';
import { FirestoreBloqueiosRepository } from './modules/agenda/bloqueios-repository.js';
import { FirestoreHorariosFixosRepository } from './modules/agenda/horarios-fixos-repository.js';
import { FirestoreClientesRepository } from './modules/clientes/clientes-repository.js';
import { FirestoreNotificacoesRepository } from './modules/notificacoes/notificacoes-repository.js';
import { FirestoreProfissionaisRepository } from './modules/profissionais/profissionais-repository.js';
import { FirestoreServicosRepository } from './modules/servicos/servicos-repository.js';
import {
  solicitarAgendamentoInputSchema,
  alterarAgendamentoInputSchema,
  cancelarAgendamentoInputSchema,
  atualizarStatusAgendamentoInputSchema,
  salvarFichaAnamneseInputSchema,
  registrarLiberacaoMedicaInputSchema,
  registrarDocumentoLiberacaoMedicaInputSchema,
  type DocumentoLiberacaoMedica,
  type RegistrarDocumentoLiberacaoMedicaInput,
} from '@clinica/shared';
import {
  obterHorarios,
  consultarGradeHorariosDisponiveis,
  HorariosBusinessError,
} from './modules/horarios/horarios-service.js';
import {
  calcularOitoIndicadoresPainel,
  type ParametrosCalculoIndicadores,
} from './modules/indicadores/indicadores-service.js';

interface ServiceAccountJson {
  project_id?: unknown;
  client_email?: unknown;
  private_key?: unknown;
}

class RequestBodyError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

function createFirestore() {
  if (process.env['FIRESTORE_EMULATOR_HOST']) {
    const projectId = process.env['GCLOUD_PROJECT'] ?? 'demo-clinica-local';
    return getFirestore(initializeApp({ projectId }));
  }

  const rawServiceAccount = process.env['FIREBASE_SERVICE_ACCOUNT_JSON'];
  if (!rawServiceAccount) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON não foi configurada.');
  }

  let serviceAccount: ServiceAccountJson;
  try {
    serviceAccount = JSON.parse(rawServiceAccount) as ServiceAccountJson;
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON não contém um JSON válido.');
  }

  if (
    typeof serviceAccount.project_id !== 'string' ||
    typeof serviceAccount.client_email !== 'string' ||
    typeof serviceAccount.private_key !== 'string'
  ) {
    throw new Error('A credencial Firebase não contém os campos obrigatórios.');
  }

  const app = initializeApp({
    credential: cert({
      projectId: serviceAccount.project_id,
      clientEmail: serviceAccount.client_email,
      privateKey: serviceAccount.private_key,
    }),
    projectId: serviceAccount.project_id,
  });

  return getFirestore(app);
}

const allowedOrigins = new Set(
  (process.env['CORS_ALLOWED_ORIGINS'] ?? 'https://clinica.kndevs.tech,http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
);

function sendJson(response: ServerResponse, statusCode: number, body: unknown) {
  response.statusCode = statusCode;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(body));
}

function applyCors(request: IncomingMessage, response: ServerResponse): boolean {
  const origin = request.headers.origin;
  if (origin && !allowedOrigins.has(origin)) {
    sendJson(response, 403, { error: 'Origem não autorizada.' });
    return false;
  }

  response.setHeader('Vary', 'Origin');
  if (origin) {
    response.setHeader('Access-Control-Allow-Origin', origin);
  }
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  response.setHeader('Access-Control-Max-Age', '3600');
  return true;
}

type AuditInput = Parameters<typeof registrarAuditoria>[0];

interface CoolifyApiDependencies {
  firestore: Firestore;
  authVerifier: AuthTokenVerifier;
  cancelAppointment: typeof cancelarAgendamentoService;
  updateAppointmentStatus: typeof atualizarStatusAgendamentoService;
  getClinicSchedule: (firestore: Firestore) => ReturnType<typeof obterHorarios>;
  getAdminPanelIndicators: (
    firestore: Firestore,
    params: ParametrosCalculoIndicadores,
  ) => ReturnType<typeof calcularOitoIndicadoresPainel>;
  writeAudit: (input: AuditInput) => Promise<unknown>;
  updateMedicalRelease: typeof registrarLiberacaoMedicaService;
  registerMedicalDocument: (
    input: RegistrarDocumentoLiberacaoMedicaInput,
    caminhoStorage: string,
  ) => Promise<{ documento: DocumentoLiberacaoMedica; caminhoAnterior?: string }>;
  findMedicalDocument: (clienteId: string) => Promise<DocumentoLiberacaoMedica | undefined>;
  documentStorage: DocumentoLiberacaoStorage;
  isRegisteredAdmin: (uid: string) => Promise<boolean>;
  notifyMedicalDocumentReceived: (input: { clienteId: string }) => Promise<void>;
  notifyMedicalReleaseRequested: (input: { clienteId: string; mensagem?: string }) => Promise<void>;
}

export function createCoolifyApi(
  overrides: Partial<CoolifyApiDependencies> = {},
): ReturnType<typeof createServer> {
  const firestore = overrides.firestore ?? createFirestore();
  const authVerifier = overrides.authVerifier ?? getAuth();
  const cancelAppointment = overrides.cancelAppointment ?? cancelarAgendamentoService;
  const updateAppointmentStatus =
    overrides.updateAppointmentStatus ?? atualizarStatusAgendamentoService;
  const getClinicSchedule = overrides.getClinicSchedule ?? obterHorarios;
  const getAdminPanelIndicators =
    overrides.getAdminPanelIndicators ??
    ((db: Firestore, params: ParametrosCalculoIndicadores) =>
      calcularOitoIndicadoresPainel(
        new FirestoreAgendamentosRepository(db),
        new FirestoreClientesRepository(db),
        new FirestoreServicosRepository(db),
        params,
      ));
  const writeAudit =
    overrides.writeAudit ??
    ((input: AuditInput) => registrarAuditoria(input, new FirestoreAuditoriaRepository()));
  const updateMedicalRelease = overrides.updateMedicalRelease ?? registrarLiberacaoMedicaService;
  const registerMedicalDocument =
    overrides.registerMedicalDocument ??
    (async (input: RegistrarDocumentoLiberacaoMedicaInput, caminhoStorage: string) => {
      const repo = new FirestoreAnamneseRepository(firestore);
      const ficha = await repo.obterPorClienteId(input.clienteId);
      if (!ficha) throw new AnamneseBusinessError('Ficha de anamnese não encontrada.', 404);
      if (!ficha.exigeLiberacaoMedica) {
        throw new AnamneseBusinessError(
          'A clínica ainda não solicitou documento de liberação médica para esta ficha.',
          409,
        );
      }
      const documento: DocumentoLiberacaoMedica = {
        nomeArquivo: input.nomeArquivo,
        contentType: input.contentType,
        tamanhoBytes: input.tamanhoBytes,
        caminhoStorage,
        enviadoEm: new Date().toISOString(),
      };
      await repo.salvarDocumentoLiberacao(input.clienteId, documento);
      return { documento, caminhoAnterior: ficha.liberacaoMedicaArquivo?.caminhoStorage };
    });
  const findMedicalDocument =
    overrides.findMedicalDocument ??
    (async (clienteId: string) =>
      (await new FirestoreAnamneseRepository(firestore).obterPorClienteId(clienteId))
        ?.liberacaoMedicaArquivo);
  const documentStorage =
    overrides.documentStorage ?? new DocumentoLiberacaoStorage(process.env['UPLOADS_DIR']?.trim());
  const isRegisteredAdmin =
    overrides.isRegisteredAdmin ??
    (async (uid: string) =>
      (await firestore.collection('admins').doc(uid).get()).data()?.['role'] === 'admin');
  /** Reconhece a administradora como as regras do Firestore: claim ou cadastro em admins/{uid}. */
  const autenticarComCadastroAdmin = async (authorization: string | undefined) => {
    const user = await extrairUsuarioAutenticado(authorization, authVerifier);
    if (user.isAdmin) return user;
    try {
      if (await isRegisteredAdmin(user.uid)) {
        return { ...user, isAdmin: true, isClient: false, role: 'admin' as const };
      }
    } catch (error) {
      console.error('Erro ao consultar o cadastro de administradores:', error);
    }
    return user;
  };
  const notifyMedicalDocumentReceived =
    overrides.notifyMedicalDocumentReceived ??
    (async ({ clienteId }: { clienteId: string }) => {
      const ficha = await new FirestoreAnamneseRepository(firestore).obterPorClienteId(clienteId);
      await new FirestoreNotificacoesRepository(firestore).salvar({
        id: `notif_documento_liberacao_${clienteId}_${Date.now()}`,
        destinatarioId: 'admin',
        destinatarioTipo: 'admin',
        evento: 'confirmacao',
        tipo: 'sistema',
        titulo: 'Documento de liberação médica recebido',
        mensagem: `O cliente ${ficha?.clienteNome || clienteId} enviou um documento para análise.`,
        lida: false,
        createdAt: new Date().toISOString(),
        link: `/admin/clientes/${clienteId}`,
      });
    });
  const notifyMedicalReleaseRequested =
    overrides.notifyMedicalReleaseRequested ??
    (async (input: { clienteId: string; mensagem?: string }) => {
      await new FirestoreNotificacoesRepository(firestore).salvar({
        id: `notif_liberacao_medica_${input.clienteId}_${Date.now()}`,
        destinatarioId: input.clienteId,
        destinatarioTipo: 'cliente',
        evento: 'confirmacao',
        tipo: 'sistema',
        titulo: 'A clínica solicitou uma liberação médica',
        mensagem:
          input.mensagem?.trim() ||
          'Envie o documento de liberação médica pela sua ficha de anamnese.',
        lida: false,
        createdAt: new Date().toISOString(),
        link: '/anamnese',
      });
    });

  return createServer(async (request, response) => {
    if (!applyCors(request, response)) return;

    if (request.method === 'OPTIONS') {
      response.statusCode = 204;
      response.end();
      return;
    }

    const url = new URL(request.url ?? '/', 'http://localhost');

    if (url.pathname === '/health' && request.method === 'GET') {
      sendJson(response, 200, { status: 'ok' });
      return;
    }

    if (url.pathname === '/salvarFichaAnamnese' && request.method === 'POST') {
      try {
        const user = await extrairUsuarioAutenticado(request.headers.authorization, authVerifier);
        const payload = salvarFichaAnamneseInputSchema.safeParse(await readJsonBody(request));
        if (!payload.success) {
          sendJson(response, 400, { error: 'Dados da ficha de anamnese inválidos.' });
          return;
        }

        const ficha = await salvarFichaAnamneseService({
          input: payload.data,
          usuarioAutenticado: user,
          repo: new FirestoreAnamneseRepository(firestore),
          notifRepo: new FirestoreNotificacoesRepository(firestore),
        });

        try {
          await registrarAuditoria(
            {
              usuarioId: user.uid,
              usuarioEmail: user.email ?? null,
              usuarioRole: user.isAdmin ? 'admin' : 'cliente',
              acao: 'anamnese.ficha_salva',
              recurso: 'anamneses',
              recursoId: ficha.clienteId,
              dadosAfetados: {
                clienteId: ficha.clienteId,
                exigeLiberacaoMedica: ficha.exigeLiberacaoMedica,
                contraindicacoes: ficha.contraindicacoes,
              },
              ip: request.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() ?? null,
              userAgent: request.headers['user-agent'] ?? null,
            },
            new FirestoreAuditoriaRepository(),
          );
        } catch (error) {
          console.error('Erro ao gravar auditoria da ficha de anamnese:', error);
        }

        sendJson(response, 200, {
          sucesso: true,
          mensagem: 'Ficha de anamnese salva com sucesso.',
          dados: ficha,
        });
        return;
      } catch (error) {
        if (error instanceof AuthError || error instanceof AnamneseBusinessError) {
          sendJson(response, error.statusCode, { error: error.message });
          return;
        }
        if (error instanceof SyntaxError) {
          sendJson(response, 400, { error: 'O corpo da requisição não contém JSON válido.' });
          return;
        }
        if (error instanceof RequestBodyError) {
          sendJson(response, error.statusCode, { error: error.message });
          return;
        }
        console.error('Erro ao salvar ficha de anamnese no serviço Coolify:', error);
        sendJson(response, 500, { error: 'Erro interno ao salvar ficha de anamnese.' });
        return;
      }
    }

    if (url.pathname === '/salvarFichaAnamnese' && request.method !== 'POST') {
      response.setHeader('Allow', 'POST, OPTIONS');
      sendJson(response, 405, { error: 'Método não permitido. Use POST.' });
      return;
    }

    if (url.pathname === '/atualizarLiberacaoMedica' && request.method === 'POST') {
      try {
        const user = await autenticarComCadastroAdmin(request.headers.authorization);
        exigirAdministrador(user);

        const payload = registrarLiberacaoMedicaInputSchema.safeParse(await readJsonBody(request));
        if (!payload.success) {
          sendJson(response, 400, { error: 'Dados de liberação médica inválidos.' });
          return;
        }

        const ficha = await updateMedicalRelease({
          input: payload.data,
          usuarioAutenticado: user,
          repo: new FirestoreAnamneseRepository(firestore),
        });

        if (payload.data.exigeLiberacaoMedica === true && payload.data.aprovada === false) {
          try {
            await notifyMedicalReleaseRequested({
              clienteId: ficha.clienteId,
              mensagem: payload.data.observacoes,
            });
          } catch (error) {
            console.error('Erro ao notificar o cliente sobre a liberação médica:', error);
          }
        }

        try {
          await writeAudit({
            usuarioId: user.uid,
            usuarioEmail: user.email ?? null,
            usuarioRole: 'admin',
            acao: 'anamnese.liberacao_medica_atualizada',
            recurso: 'anamneses',
            recursoId: ficha.clienteId,
            dadosAfetados: {
              clienteId: ficha.clienteId,
              aprovada: ficha.liberacaoMedicaAprovada,
              exigeLiberacaoMedica: ficha.exigeLiberacaoMedica,
            },
            ip: request.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() ?? null,
            userAgent: request.headers['user-agent'] ?? null,
          });
        } catch (error) {
          console.error('Erro ao gravar auditoria da liberação médica:', error);
        }

        sendJson(response, 200, {
          sucesso: true,
          mensagem: 'Liberação médica atualizada com sucesso.',
          dados: ficha,
        });
        return;
      } catch (error) {
        if (error instanceof AuthError || error instanceof AnamneseBusinessError) {
          sendJson(response, error.statusCode, { error: error.message });
          return;
        }
        if (error instanceof SyntaxError) {
          sendJson(response, 400, { error: 'O corpo da requisição não contém JSON válido.' });
          return;
        }
        if (error instanceof RequestBodyError) {
          sendJson(response, error.statusCode, { error: error.message });
          return;
        }
        console.error('Erro ao atualizar liberação médica no serviço Coolify:', error);
        sendJson(response, 500, { error: 'Erro interno ao atualizar liberação médica.' });
        return;
      }
    }

    if (url.pathname === '/atualizarLiberacaoMedica' && request.method !== 'POST') {
      response.setHeader('Allow', 'POST, OPTIONS');
      sendJson(response, 405, { error: 'Método não permitido. Use POST.' });
      return;
    }

    if (url.pathname === '/enviarDocumentoLiberacaoMedica') {
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST, OPTIONS');
        sendJson(response, 405, { error: 'Método não permitido. Use POST.' });
        return;
      }
      try {
        const user = await autenticarComCadastroAdmin(request.headers.authorization);
        const clienteId = url.searchParams.get('clienteId') ?? '';
        if (!user.isAdmin && clienteId !== user.uid) {
          sendJson(response, 403, { error: 'Acesso não autorizado a esta ficha.' });
          return;
        }
        const conteudo = await readBinaryBody(request, MAX_DOCUMENTO_BYTES);
        const payload = registrarDocumentoLiberacaoMedicaInputSchema.safeParse({
          clienteId,
          nomeArquivo: url.searchParams.get('nomeArquivo'),
          contentType: request.headers['content-type'],
          tamanhoBytes: conteudo.length,
        });
        if (!payload.success || !conteudoCorresponde(conteudo, payload.data.contentType)) {
          sendJson(response, 400, {
            error: 'Envie um arquivo PDF, JPG ou PNG válido de até 10 MB.',
          });
          return;
        }

        const caminho = await documentStorage.salvar(payload.data.clienteId, conteudo);
        let registro;
        try {
          registro = await registerMedicalDocument(payload.data, caminho);
        } catch (error) {
          await documentStorage.remover(payload.data.clienteId, caminho);
          throw error;
        }
        if (registro.caminhoAnterior?.startsWith('servidor/')) {
          try {
            await documentStorage.remover(payload.data.clienteId, registro.caminhoAnterior);
          } catch (error) {
            console.error('Erro ao remover o documento anterior:', error);
          }
        }

        if (!user.isAdmin) {
          try {
            await notifyMedicalDocumentReceived({ clienteId: payload.data.clienteId });
          } catch (error) {
            console.error('Erro ao notificar a administradora sobre o documento:', error);
          }
        }

        sendJson(response, 200, {
          sucesso: true,
          mensagem: 'Documento de liberação médica registrado na ficha.',
          dados: registro.documento,
        });
      } catch (error) {
        sendDocumentError(response, error, 'Erro interno ao registrar o documento.');
      }
      return;
    }

    if (url.pathname === '/baixarDocumentoLiberacaoMedica') {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET, OPTIONS');
        sendJson(response, 405, { error: 'Método não permitido. Use GET.' });
        return;
      }
      try {
        const user = await autenticarComCadastroAdmin(request.headers.authorization);
        const clienteId = url.searchParams.get('clienteId') ?? '';
        if (!user.isAdmin && clienteId !== user.uid) {
          sendJson(response, 403, { error: 'Acesso não autorizado a esta ficha.' });
          return;
        }
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(clienteId)) {
          sendJson(response, 400, { error: 'Identificador de cliente inválido.' });
          return;
        }
        const documento = await findMedicalDocument(clienteId);
        if (!documento) {
          sendJson(response, 404, { error: 'Nenhum documento anexado a esta ficha.' });
          return;
        }
        const conteudo = await documentStorage.ler(clienteId, documento.caminhoStorage);
        response.writeHead(200, {
          'Content-Type': documento.contentType,
          'Content-Length': conteudo.length,
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(documento.nomeArquivo)}`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        response.end(conteudo);
      } catch (error) {
        sendDocumentError(response, error, 'Erro interno ao abrir o documento.');
      }
      return;
    }

    if (url.pathname === '/solicitarAgendamento' || url.pathname === '/alterarAgendamento') {
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST, OPTIONS');
        sendJson(response, 405, { error: 'Use POST.' });
        return;
      }
      try {
        const user = await extrairUsuarioAutenticado(request.headers.authorization, authVerifier);
        const body = await readJsonBody(request);
        const criando = url.pathname === '/solicitarAgendamento';
        const servicos = new FirestoreServicosRepository(firestore);
        const bloqueios = new FirestoreBloqueiosRepository(firestore);
        const fixos = new FirestoreHorariosFixosRepository(firestore);
        const profissionais = new FirestoreProfissionaisRepository(firestore);
        const fichas = new FirestoreAnamneseRepository(firestore);
        const dados = await firestore.runTransaction(async (tx) => {
          const reservas = new FirestoreAgendamentosRepository(firestore, tx);
          const avisos = new FirestoreNotificacoesRepository(firestore, tx);
          const criar = criando ? solicitarAgendamentoInputSchema.parse(body) : undefined;
          const alterar = criando ? undefined : alterarAgendamentoInputSchema.parse(body);
          const atual = alterar ? await reservas.buscarPorId(alterar.agendamentoId) : undefined;
          if (alterar && !atual)
            throw new AgendamentoBusinessError('Agendamento não encontrado.', 404);
          const profissionalId =
            criar?.profissionalId ?? alterar?.novoProfissionalId ?? atual?.profissionalId;
          if (!profissionalId) throw new AgendamentoBusinessError('Profissional ausente.', 400);
          // Serializa reservas do profissional mesmo quando a consulta de conflitos está vazia.
          const controle = firestore.collection('controleAgenda').doc(profissionalId);
          await tx.get(controle);
          const horarios = await obterHorarios(firestore, profissionalId);
          let reserva;
          if (criar) {
            const servico = await servicos.buscarPorId(criar.servicoId);
            if (!servico) throw new AgendamentoBusinessError('Serviço não encontrado.', 404);
            reserva = await solicitarNovoAgendamento(
              {
                ...criar,
                servicoNome: servico.nome,
                valorTotalEmCentavos: servico.precoEmCentavos,
                dataHoraInicio: new Date(criar.dataHoraInicio).toISOString(),
              },
              user,
              reservas,
              avisos,
              servicos,
              bloqueios,
              fixos,
              horarios,
              profissionais,
              fichas,
              new Date(),
              new FirestoreClientesRepository(firestore),
              'America/Sao_Paulo',
            );
          } else if (alterar) {
            reserva = await alterarAgendamentoExistente(
              {
                ...alterar,
                novaDataHoraInicio: new Date(alterar.novaDataHoraInicio).toISOString(),
              },
              user,
              reservas,
              avisos,
              new Date(),
              bloqueios,
              fixos,
              horarios,
              profissionais,
              servicos,
              fichas,
              'America/Sao_Paulo',
            );
          } else throw new AgendamentoBusinessError('Solicitação inválida.', 400);
          tx.set(controle, { ultimaReserva: reserva.id });
          return reserva;
        });
        sendJson(response, criando ? 201 : 200, { sucesso: true, dados });
      } catch (error) {
        if (
          error instanceof AuthError ||
          error instanceof AgendamentoBusinessError ||
          error instanceof HorariosBusinessError ||
          error instanceof RequestBodyError
        ) {
          sendJson(response, error.statusCode, { error: error.message });
        } else if (error instanceof SyntaxError) {
          sendJson(response, 400, { error: 'O corpo da requisição não contém JSON válido.' });
        } else if (error instanceof Error && error.name === 'ZodError') {
          const issues = (
            error as Error & {
              issues?: Array<{ path?: Array<string | number>; message?: string }>;
            }
          ).issues;
          const detalhes = Array.isArray(issues)
            ? issues.map((issue) => ({
                campo: issue.path?.join('.') || 'payload',
                mensagem: issue.message || 'Valor inválido.',
              }))
            : [];
          sendJson(response, 400, {
            error: 'Dados do agendamento inválidos.',
            ...(detalhes.length ? { detalhes } : {}),
          });
        } else {
          console.error('Erro ao reservar horário:', error);
          sendJson(response, 500, { error: 'Erro ao reservar horário.' });
        }
      }
      return;
    }

    if (url.pathname === '/cancelarAgendamento' && request.method === 'POST') {
      try {
        const user = await extrairUsuarioAutenticado(request.headers.authorization, authVerifier);
        const payload = cancelarAgendamentoInputSchema.safeParse(await readJsonBody(request));
        if (!payload.success) {
          sendJson(response, 400, { error: 'Dados da requisição inválidos.' });
          return;
        }

        const agendamento = await cancelAppointment(
          payload.data,
          user,
          new FirestoreAgendamentosRepository(firestore),
          new FirestoreNotificacoesRepository(firestore),
        );

        try {
          await writeAudit({
            usuarioId: user.uid,
            usuarioEmail: user.email ?? null,
            usuarioRole: user.isAdmin ? 'admin' : 'cliente',
            acao: 'agendamento.cancelado',
            recurso: 'agendamentos',
            recursoId: agendamento.id,
            dadosAfetados: {
              status: agendamento.status,
              classificacaoCancelamento: agendamento.classificacaoCancelamento,
              sinalRetido: agendamento.sinalRetido,
            },
            ip: request.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() ?? null,
            userAgent: request.headers['user-agent'] ?? null,
          });
        } catch (error) {
          console.error('Erro ao gravar auditoria do cancelamento:', error);
        }

        sendJson(response, 200, {
          sucesso: true,
          mensagem: 'Agendamento cancelado.',
          dados: agendamento,
        });
        return;
      } catch (error) {
        if (error instanceof AuthError || error instanceof AgendamentoBusinessError) {
          sendJson(response, error.statusCode, { error: error.message });
          return;
        }
        if (error instanceof SyntaxError) {
          sendJson(response, 400, { error: 'O corpo da requisição não contém JSON válido.' });
          return;
        }
        if (error instanceof RequestBodyError) {
          sendJson(response, error.statusCode, { error: error.message });
          return;
        }
        console.error('Erro ao cancelar agendamento no serviço Coolify:', error);
        sendJson(response, 500, { error: 'Erro interno ao cancelar agendamento.' });
        return;
      }
    }

    if (url.pathname === '/cancelarAgendamento' && request.method !== 'POST') {
      response.setHeader('Allow', 'POST, OPTIONS');
      sendJson(response, 405, { error: 'Método não permitido. Use POST.' });
      return;
    }

    if (url.pathname === '/atualizarStatusAgendamento' && request.method === 'POST') {
      try {
        const user = await extrairUsuarioAutenticado(request.headers.authorization, authVerifier);
        exigirAdministrador(user);

        const payload = atualizarStatusAgendamentoInputSchema.safeParse(
          await readJsonBody(request),
        );
        if (!payload.success) {
          sendJson(response, 400, { error: 'Dados da requisição inválidos.' });
          return;
        }

        const agendamento = await updateAppointmentStatus(
          payload.data,
          user,
          new FirestoreAgendamentosRepository(firestore),
          new FirestoreNotificacoesRepository(firestore),
          undefined,
          new FirestoreAnamneseRepository(firestore),
          new FirestoreClientesRepository(firestore),
          new FirestoreServicosRepository(firestore),
        );

        try {
          await writeAudit({
            usuarioId: user.uid,
            usuarioEmail: user.email ?? null,
            usuarioRole: 'admin',
            acao: 'agendamento.status_atualizado',
            recurso: 'agendamentos',
            recursoId: agendamento.id,
            dadosAfetados: {
              status: agendamento.status,
              ...(payload.data.observacoes !== undefined
                ? { observacoes: payload.data.observacoes }
                : {}),
            },
            ip: request.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() ?? null,
            userAgent: request.headers['user-agent'] ?? null,
          });
        } catch (error) {
          console.error('Erro ao gravar auditoria da atualização do agendamento:', error);
        }

        sendJson(response, 200, {
          mensagem: `Status do agendamento atualizado para '${agendamento.status}' com sucesso.`,
          dados: agendamento,
        });
        return;
      } catch (error) {
        if (error instanceof AuthError || error instanceof AgendamentoBusinessError) {
          sendJson(response, error.statusCode, { error: error.message });
          return;
        }
        if (error instanceof SyntaxError) {
          sendJson(response, 400, { error: 'O corpo da requisição não contém JSON válido.' });
          return;
        }
        if (error instanceof RequestBodyError) {
          sendJson(response, error.statusCode, { error: error.message });
          return;
        }
        console.error('Erro ao atualizar status do agendamento no serviço Coolify:', error);
        sendJson(response, 500, { error: 'Erro interno ao atualizar status do agendamento.' });
        return;
      }
    }

    if (url.pathname === '/atualizarStatusAgendamento' && request.method !== 'POST') {
      response.setHeader('Allow', 'POST, OPTIONS');
      sendJson(response, 405, { error: 'Método não permitido. Use POST.' });
      return;
    }

    if (url.pathname === '/obterPainelIndicadoresAdmin') {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET, OPTIONS');
        sendJson(response, 405, { error: 'Método não permitido. Use GET.' });
        return;
      }

      try {
        const user = await extrairUsuarioAutenticado(request.headers.authorization, authVerifier);
        exigirAdministrador(user);

        const criterioMinimoRaw = url.searchParams.get('criterioMinimoRecorrencia');
        const criterioMinimoParsed = criterioMinimoRaw
          ? Number.parseInt(criterioMinimoRaw, 10)
          : undefined;
        const params: ParametrosCalculoIndicadores = {
          dataReferencia: url.searchParams.get('dataReferencia') ?? undefined,
          mesReferencia: url.searchParams.get('mesReferencia') ?? undefined,
          criterioMinimoRecorrencia:
            criterioMinimoParsed !== undefined && !Number.isNaN(criterioMinimoParsed)
              ? criterioMinimoParsed
              : undefined,
          configuracaoHorarios: await getClinicSchedule(firestore),
        };
        const painel = await getAdminPanelIndicators(firestore, params);
        sendJson(response, 200, { sucesso: true, dados: painel });
      } catch (error) {
        if (error instanceof AuthError || error instanceof HorariosBusinessError) {
          sendJson(response, error.statusCode, { error: error.message });
          return;
        }
        console.error('Erro ao calcular indicadores administrativos no serviço Coolify:', error);
        sendJson(response, 500, { error: 'Erro interno ao calcular indicadores administrativos.' });
      }
      return;
    }

    if (url.pathname !== '/obterHorariosDisponiveis') {
      sendJson(response, 404, { error: 'Rota não encontrada.' });
      return;
    }

    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET, OPTIONS');
      sendJson(response, 405, { error: 'Método não permitido. Use GET.' });
      return;
    }

    try {
      const params = {
        fusoHorarioOffset: '-03:00',
        ...Object.fromEntries(url.searchParams.entries()),
      };
      const agendamentosRepo = new FirestoreAgendamentosRepository(firestore);
      const bloqueiosRepo = new FirestoreBloqueiosRepository(firestore);
      const horariosFixosRepo = new FirestoreHorariosFixosRepository(firestore);
      const servicosRepo = new FirestoreServicosRepository(firestore);
      const profissionaisRepo = new FirestoreProfissionaisRepository(firestore);

      const resultado = await consultarGradeHorariosDisponiveis(
        params,
        firestore,
        agendamentosRepo,
        bloqueiosRepo,
        horariosFixosRepo,
        servicosRepo,
        undefined,
        profissionaisRepo,
        new Date(),
      );

      sendJson(response, 200, { sucesso: true, dados: resultado });
    } catch (error) {
      if (error instanceof HorariosBusinessError) {
        sendJson(response, error.statusCode, { error: error.message });
        return;
      }

      if (error instanceof Error && error.name === 'ZodError') {
        sendJson(response, 400, { error: 'Parâmetros de consulta de horários inválidos.' });
        return;
      }

      console.error('Erro ao consultar disponibilidade no serviço Coolify:', error);
      sendJson(response, 500, { error: 'Erro interno ao consultar disponibilidade.' });
    }
  });
}

function sendDocumentError(response: ServerResponse, error: unknown, mensagem: string) {
  if (
    error instanceof AuthError ||
    error instanceof AnamneseBusinessError ||
    error instanceof RequestBodyError
  ) {
    sendJson(response, error.statusCode, { error: error.message });
    return;
  }
  console.error(mensagem, error);
  sendJson(response, 500, { error: mensagem });
}

async function readBinaryBody(request: IncomingMessage, limite: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    // Continua consumindo o corpo para conseguir responder, sem acumular o excesso.
    if (total <= limite) chunks.push(buffer);
  }
  if (total > limite) throw new RequestBodyError('O arquivo deve ter até 10 MB.', 413);
  return Buffer.concat(chunks);
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > 1_000_000) {
      throw new RequestBodyError('Corpo da requisição excede o limite permitido.', 413);
    }
    chunks.push(buffer);
  }

  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SyntaxError('O corpo da requisição deve ser um objeto JSON.');
  }
  return parsed as Record<string, unknown>;
}

if (process.env['NODE_ENV'] !== 'test') {
  const port = Number(process.env['PORT'] ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT deve ser um número entre 1 e 65535.');
  }

  const server = createCoolifyApi();
  server.listen(port, '0.0.0.0', () => {
    console.info(`API do Coolify iniciada na porta ${port}.`);
  });
}
