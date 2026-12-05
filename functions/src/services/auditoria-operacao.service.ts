import type { UsuarioRoleAuditoria } from '@clinica/shared';
import { registrarAuditoria } from '../modules/auditoria/auditoria-service.js';
import { obterAuditoriaRepository } from '../models/auditoria.model.js';

export async function registrarAuditoriaOperacao(params: {
  usuario: { uid: string; email?: string | null; role?: string | null } | null;
  acao: string;
  recurso: string;
  recursoId: string;
  dadosAfetados: Record<string, unknown>;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<void> {
  try {
    const role: UsuarioRoleAuditoria =
      params.usuario?.role === 'admin'
        ? 'admin'
        : params.usuario?.role === 'cliente'
          ? 'cliente'
          : params.usuario
            ? 'cliente'
            : 'anonimo';

    const recursoId =
      typeof params.recursoId === 'string' && params.recursoId.trim().length > 0
        ? params.recursoId
        : 'recurso_sem_id';

    await registrarAuditoria(
      {
        usuarioId: params.usuario?.uid ?? 'anonimo',
        usuarioEmail: params.usuario?.email ?? null,
        usuarioRole: role,
        acao: params.acao,
        recurso: params.recurso,
        recursoId,
        dadosAfetados: params.dadosAfetados,
        ip: params.ip ?? null,
        userAgent: params.userAgent ?? null,
      },
      obterAuditoriaRepository(),
    );
  } catch (err) {
    console.error(`Erro ao gravar auditoria para ação [${params.acao}]:`, err);
  }
}
