import type { Firestore } from 'firebase-admin/firestore';
import { FirestoreAgendamentosRepository } from '../modules/agendamentos/agendamentos-repository.js';
import { FirestoreBloqueiosRepository } from '../modules/agenda/bloqueios-repository.js';
import { FirestoreHorariosFixosRepository } from '../modules/agenda/horarios-fixos-repository.js';
import { FirestoreProfissionaisRepository } from '../modules/profissionais/profissionais-repository.js';
import { FirestoreServicosRepository } from '../modules/servicos/servicos-repository.js';

export function criarModeloDisponibilidade(firestore: Firestore) {
  return {
    agendamentos: new FirestoreAgendamentosRepository(firestore),
    bloqueios: new FirestoreBloqueiosRepository(firestore),
    horariosFixos: new FirestoreHorariosFixosRepository(firestore),
    servicos: new FirestoreServicosRepository(firestore),
    profissionais: new FirestoreProfissionaisRepository(firestore),
  };
}
