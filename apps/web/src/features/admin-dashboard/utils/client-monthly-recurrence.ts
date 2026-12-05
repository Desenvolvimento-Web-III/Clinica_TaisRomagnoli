import type { Agendamento } from '@clinica/shared';
import type { AdminClientListItem } from '../types';

/** Recalcula os atendimentos concluídos do mês usando a mesma regra dos indicadores. */
export function aplicarAtendimentosConcluidosDoMes(
  clients: AdminClientListItem[],
  appointments: Agendamento[],
  monthReference: string,
): AdminClientListItem[] {
  const countsByClient = new Map<string, number>();

  for (const appointment of appointments) {
    if (appointment.status !== 'concluido') continue;

    const monthOfStart = (appointment.dataHoraInicio || '').slice(0, 7);
    const monthOfCompletion = (appointment.concluidoEm || '').slice(0, 7);
    if (monthOfStart !== monthReference && monthOfCompletion !== monthReference) continue;

    countsByClient.set(appointment.clienteId, (countsByClient.get(appointment.clienteId) ?? 0) + 1);
  }

  return clients.map((client) => ({
    ...client,
    totalAtendimentosMes: countsByClient.get(client.id) ?? 0,
  }));
}
