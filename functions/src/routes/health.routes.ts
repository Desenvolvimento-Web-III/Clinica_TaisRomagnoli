import { onRequest } from 'firebase-functions/v2/https';
import { healthController } from '../controllers/health.controller.js';

export const healthCheck = onRequest({ cors: false }, healthController);
