import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DocumentoLiberacaoMedica } from '@clinica/shared';
import { AnamneseBusinessError } from './anamnese-service.js';

export const MAX_DOCUMENTO_BYTES = 10 * 1024 * 1024;

const CLIENTE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CAMINHO = /^servidor\/([A-Za-z0-9_-]{1,128})\/([0-9a-f-]{36})$/;
const ASSINATURAS: Record<DocumentoLiberacaoMedica['contentType'], number[]> = {
  'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d],
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
};

export function conteudoCorresponde(
  conteudo: Buffer,
  contentType: DocumentoLiberacaoMedica['contentType'],
) {
  return ASSINATURAS[contentType].every((byte, indice) => conteudo[indice] === byte);
}

/** Documentos de liberação médica gravados no disco do servidor (volume persistente). */
export class DocumentoLiberacaoStorage {
  constructor(private readonly diretorio: string | undefined) {}

  private raiz(): string {
    if (!this.diretorio) {
      throw new AnamneseBusinessError('O armazenamento de documentos não está configurado.', 503);
    }
    return this.diretorio;
  }

  /** Só aceita caminhos gerados pelo servidor e pertencentes ao cliente informado. */
  private resolver(clienteId: string, caminho: string): string {
    const partes = CAMINHO.exec(caminho);
    if (!partes?.[2] || partes[1] !== clienteId) {
      throw new AnamneseBusinessError('Documento não encontrado. Envie o arquivo novamente.', 404);
    }
    return join(this.raiz(), clienteId, partes[2]);
  }

  /** Grava sempre em um arquivo novo, sem sobrescrever o documento anterior. */
  async salvar(clienteId: string, conteudo: Buffer): Promise<string> {
    if (!CLIENTE_ID.test(clienteId)) {
      throw new AnamneseBusinessError('Identificador de cliente inválido.', 400);
    }
    const pasta = join(this.raiz(), clienteId);
    await mkdir(pasta, { recursive: true, mode: 0o700 });
    const nome = randomUUID();
    await writeFile(join(pasta, nome), conteudo, { flag: 'wx', mode: 0o600 });
    return `servidor/${clienteId}/${nome}`;
  }

  async ler(clienteId: string, caminho: string): Promise<Buffer> {
    const arquivo = this.resolver(clienteId, caminho);
    try {
      return await readFile(arquivo);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      throw new AnamneseBusinessError('Documento não encontrado. Envie o arquivo novamente.', 404);
    }
  }

  async remover(clienteId: string, caminho: string): Promise<void> {
    await rm(this.resolver(clienteId, caminho), { force: true });
  }
}
