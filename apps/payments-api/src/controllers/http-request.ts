import type { IncomingMessage } from 'node:http';
import { getAuth } from 'firebase-admin/auth';
import type { JsonMap } from '../models/types.js';

export async function readJson(request: IncomingMessage): Promise<JsonMap> {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk.toString();
    if (raw.length > 32_000) throw new Error('Corpo da solicitação excede o limite.');
  }
  const parsed: unknown = raw ? JSON.parse(raw) : {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Corpo JSON inválido.');
  }
  return parsed as JsonMap;
}

/** Retorna null quando não há token Bearer; token inválido lança erro tratado no servidor. */
export async function authenticate(request: IncomingMessage) {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith('Bearer ')) return null;
  return getAuth().verifyIdToken(authorization.slice('Bearer '.length));
}
