import type { ServerResponse } from 'node:http';
import type { JsonMap } from '../models/types.js';

export interface HttpResult {
  statusCode: number;
  body: JsonMap;
}

export function reply(statusCode: number, body: JsonMap): HttpResult {
  return { statusCode, body };
}

export function sendJson(response: ServerResponse, status: number, body: JsonMap) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

export function sendResult(response: ServerResponse, result: HttpResult) {
  sendJson(response, result.statusCode, result.body);
}

export function applyCorsHeaders(
  response: ServerResponse,
  origin: string | undefined,
  allowedOrigins: Set<string>,
) {
  if (!origin || !allowedOrigins.has(origin)) return;
  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Vary', 'Origin');
  response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}
