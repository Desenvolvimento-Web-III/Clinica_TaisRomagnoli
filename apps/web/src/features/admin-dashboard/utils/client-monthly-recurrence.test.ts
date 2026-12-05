import { describe, expect, it } from 'vitest';
import type { Agendamento } from '@clinica/shared';
import type { AdminClientListItem } from '../types';
import { aplicarAtendimentosConcluidosDoMes } from './client-monthly-recurrence';

const client = (id: string, totalAtendimentosMes = 0): AdminClientListItem => ({
  id,
  nome: `Cliente ${id}`,
  email: '',
  telefone: '',
  status: 'ativo',
  totalAtendimentosMes,
});

const appointment = (
  id: string,
  clienteId: string,
  status: Agendamento['status'],
  dataHoraInicio: string,
  concluidoEm?: string,
): Agendamento =>
  ({
    id,
    clienteId,
    clienteNome: `Cliente ${clienteId}`,
    servicoId: 'service-1',
    servicoNome: 'Massagem',
    duracaoMinutos: 60,
    valorTotalEmCentavos: 10000,
    valorSinalEmCentavos: 3000,
    saldoRestanteEmCentavos: 7000,
    dataHoraInicio,
    dataHoraFim: dataHoraInicio,
    intervaloAposMinutos: 0,
    profissionalId: 'professional-1',
    profissionalNome: 'Profissional',
    status,
    metodoPagamento: 'pix',
    origem: 'app_cliente',
    sinalIsento: false,
    createdAt: dataHoraInicio,
    updatedAt: dataHoraInicio,
    ...(concluidoEm ? { concluidoEm } : {}),
  }) as Agendamento;

describe('aplicarAtendimentosConcluidosDoMes', () => {
  it('deriva a recorrência dos agendamentos concluídos do mês, ignorando perfis desatualizados', () => {
    const clients = [client('client-1', 0), client('client-2', 8)];
    const appointments = [
      appointment('a1', 'client-1', 'concluido', '2026-12-02T10:00:00.000Z'),
      appointment('a2', 'client-1', 'concluido', '2026-12-03T10:00:00.000Z'),
      appointment('a3', 'client-1', 'cancelado', '2026-12-04T10:00:00.000Z'),
      appointment('a4', 'client-2', 'concluido', '2026-11-30T10:00:00.000Z'),
    ];

    expect(aplicarAtendimentosConcluidosDoMes(clients, appointments, '2026-12')).toEqual([
      { ...clients[0], totalAtendimentosMes: 2 },
      { ...clients[1], totalAtendimentosMes: 0 },
    ]);
  });

  it('usa o mês de conclusão quando a sessão foi agendada em outro mês', () => {
    const clients = [client('client-1')];
    const appointments = [
      appointment(
        'a1',
        'client-1',
        'concluido',
        '2026-11-30T23:00:00.000Z',
        '2026-12-01T00:00:00.000Z',
      ),
    ];

    expect(
      aplicarAtendimentosConcluidosDoMes(clients, appointments, '2026-12')[0]?.totalAtendimentosMes,
    ).toBe(1);
  });
});
