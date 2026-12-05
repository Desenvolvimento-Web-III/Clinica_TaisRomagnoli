import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  obterLinkDocumentoLiberacaoMedica,
  uploadDocumentoLiberacaoMedica,
} from './liberacao-medica-document-service';

vi.mock('@/config/env', () => ({
  environment: { availabilityApiBaseUrl: 'https://api.teste' },
}));
vi.mock('./agendamentos-service', () => ({ getAuthToken: async () => 'token' }));

describe('documento de liberação médica', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('envia o arquivo para a API da clínica', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ dados: { nomeArquivo: 'a.pdf' } }));
    vi.stubGlobal('fetch', fetchMock);
    const file = new File(['%PDF-'], 'a.pdf', { type: 'application/pdf' });

    await uploadDocumentoLiberacaoMedica(file, 'user-1');

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.teste/enviarDocumentoLiberacaoMedica?clienteId=user-1&nomeArquivo=a.pdf',
      expect.objectContaining({ method: 'POST', body: file }),
    );
  });

  it('pede reenvio de documento salvo no caminho antigo', async () => {
    await expect(
      obterLinkDocumentoLiberacaoMedica('liberacoes-medicas/user-1/documento'),
    ).rejects.toThrow('Envie o arquivo novamente');
  });
});
