import type { Response } from 'express';

export function responderJson(response: Response, statusCode: number, body: unknown): void {
  response.status(statusCode).json(body);
}
