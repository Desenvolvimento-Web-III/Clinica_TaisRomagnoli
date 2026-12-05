import type { ServerResponse } from 'node:http';
import { sendJson } from '../views/http.view.js';

export function getHealth(response: ServerResponse) {
  sendJson(response, 200, { status: 'ok' });
}
