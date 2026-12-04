import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCreditSourceFieldUpdate, logUnhandledPaymentsApiError } from './server.js';

describe('payment credit source field updates', () => {
  it('omits delete sentinels when creating a payment without applied credit', () => {
    expect(getCreditSourceFieldUpdate(0, null, false)).toEqual({});
  });

  it('removes an old credit source only when merging an existing payment', () => {
    expect(getCreditSourceFieldUpdate(0, null, true)).toHaveProperty('creditoAgendamentoOrigemId');
  });

  it('stores the source appointment when credit was applied', () => {
    expect(getCreditSourceFieldUpdate(150, 'booking-source', false)).toEqual({
      creditoAgendamentoOrigemId: 'booking-source',
    });
  });
});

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
