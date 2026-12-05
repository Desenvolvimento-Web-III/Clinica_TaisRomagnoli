import type { ServerResponse } from 'node:http';
import type { Firestore } from 'firebase-admin/firestore';
import {
  consultarGradeHorariosDisponiveis,
  HorariosBusinessError,
} from '../modules/horarios/horarios-service.js';
import { criarModeloDisponibilidade } from '../models/availability.model.js';
import { sendJson } from '../views/http.view.js';

export async function consultarDisponibilidadeController(
  response: ServerResponse,
  firestore: Firestore,
  url: URL,
): Promise<void> {
  try {
    const params: Record<string, string> = {
      fusoHorarioOffset: '-03:00',
      ...Object.fromEntries(url.searchParams.entries()),
    };
    const modelo = criarModeloDisponibilidade(firestore);
    const resultado = await consultarGradeHorariosDisponiveis(
      params,
      firestore,
      modelo.agendamentos,
      modelo.bloqueios,
      modelo.horariosFixos,
      modelo.servicos,
      undefined,
      modelo.profissionais,
      new Date(),
    );

    sendJson(response, 200, { sucesso: true, dados: resultado });
  } catch (error) {
    if (error instanceof HorariosBusinessError) {
      sendJson(response, error.statusCode, { error: error.message });
      return;
    }

    if (error instanceof Error && error.name === 'ZodError') {
      sendJson(response, 400, { error: 'Parâmetros de consulta de horários inválidos.' });
      return;
    }

    console.error('Erro ao consultar disponibilidade no serviço Coolify:', error);
    sendJson(response, 500, { error: 'Erro interno ao consultar disponibilidade.' });
  }
}
