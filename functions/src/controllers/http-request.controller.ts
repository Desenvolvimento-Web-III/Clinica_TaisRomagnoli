export function extrairDadosRequisicao(request: {
  ip?: string;
  headers?: Record<string, unknown>;
}): { ip: string | null; userAgent: string | null } {
  const forwarded = request.headers?.['x-forwarded-for'];
  const ip =
    typeof forwarded === 'string'
      ? (forwarded.split(',')[0]?.trim() ?? null)
      : (request.ip ?? null);
  const userAgent =
    typeof request.headers?.['user-agent'] === 'string' ? request.headers['user-agent'] : null;
  return { ip, userAgent };
}
