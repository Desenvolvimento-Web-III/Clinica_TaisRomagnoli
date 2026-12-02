import { afterEach, describe, expect, it, vi } from 'vitest';
import { logUnhandledPaymentsApiError } from './server.js';

describe('payments API error logging', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs the exception and route without query strings or request credentials', () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    logUnhandledPaymentsApiError(
      new Error('Missing or insufficient permissions.'),
      'GET',
      '/api/payments/booking-secret?token=private',
    );

    expect(errorLog).toHaveBeenCalledWith(
      'Erro interno não tratado na API de pagamentos.',
      expect.objectContaining({
        method: 'GET',
        route: '/api/payments/:id',
        name: 'Error',
        message: 'Missing or insufficient permissions.',
      }),
    );
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('token=private');
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('booking-secret');
  });
});
