import {
  FirestoreAuditoriaRepository,
  type AuditoriaRepository,
} from '../modules/auditoria/auditoria-repository.js';

let repositorioAuditoriaCompartilhado: AuditoriaRepository | null = null;

export function definirAuditoriaRepositoryParaTestes(repo: AuditoriaRepository | null): void {
  repositorioAuditoriaCompartilhado = repo;
}

export function obterAuditoriaRepository(): AuditoriaRepository {
  return repositorioAuditoriaCompartilhado ?? new FirestoreAuditoriaRepository();
}
