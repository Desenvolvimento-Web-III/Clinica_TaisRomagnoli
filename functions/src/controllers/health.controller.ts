import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';
import { getHealthStatus } from '../core/health-status.js';

export function healthController(_request: Request, response: Response): void {
  response.status(200).json(getHealthStatus());
}
