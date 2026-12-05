import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Agendamento, BloqueioAgenda } from '@clinica/shared';
import { AdminAgendaCalendario } from './AdminAgendaCalendario';

function agendamentoHoje(): Agendamento {
  const inicio = new Date();
  inicio.setHours(10, 0, 0, 0);
  const fim = new Date(inicio);
  fim.setHours(11, 0, 0, 0);
  return {
    id: 'booking-today',
    clienteId: 'client-1',
    clienteNome: 'Cliente do Firestore',
    clienteEmail: 'cliente@example.com',
    clienteTelefone: '(11) 99999-0000',
    servicoId: 'service-1',
    servicoNome: 'Consulta de teste',
    duracaoMinutos: 60,
    valorTotalEmCentavos: 10000,
    valorSinalEmCentavos: 3000,
    saldoRestanteEmCentavos: 7000,
    dataHoraInicio: inicio.toISOString(),
    dataHoraFim: fim.toISOString(),
    intervaloAposMinutos: 0,
    profissionalId: 'profissional-1',
    profissionalNome: 'Profissional',
    status: 'confirmado',
    metodoPagamento: 'pix',
    origem: 'app_cliente',
    sinalIsento: false,
    createdAt: inicio.toISOString(),
    updatedAt: inicio.toISOString(),
  };
}

function agendamentoEncerrado(): Agendamento {
  const fim = new Date(Date.now() - 60 * 60 * 1000);
  const inicio = new Date(fim.getTime() - 60 * 60 * 1000);
  const appointment = agendamentoHoje();
  return {
    ...appointment,
    id: 'booking-past',
    dataHoraInicio: inicio.toISOString(),
    dataHoraFim: fim.toISOString(),
  };
}

describe('AdminAgendaCalendario', () => {
  it('exibe a visão semanal com os atendimentos do dia selecionado', () => {
    render(
      <AdminAgendaCalendario
        bloqueios={[]}
        agendamentos={[agendamentoHoje()]}
        isLoading={false}
        error={null}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getAllByTestId(/^calendar-day-\d{4}-/)).toHaveLength(7);
    expect(screen.getByTestId('calendar-appointment-booking-today')).toHaveTextContent(
      'Cliente do Firestore',
    );
  });

  it('alterna para a visão mensal e permite navegar para o mês seguinte', () => {
    render(
      <AdminAgendaCalendario
        bloqueios={[]}
        agendamentos={[]}
        isLoading={false}
        error={null}
        onRefresh={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Mês' }));
    expect(screen.getAllByTestId(/^calendar-day-\d{4}-/)).toHaveLength(42);
    const periodBefore = screen.getByTestId('calendar-period-title').textContent;

    fireEvent.click(screen.getByRole('button', { name: 'Próximo período' }));

    expect(screen.getByTestId('calendar-period-title').textContent).not.toBe(periodBefore);
  });

  it('permite iniciar edição do agendamento selecionado', () => {
    const appointment = agendamentoHoje();
    const onEditAppointment = vi.fn();
    render(
      <AdminAgendaCalendario
        bloqueios={[]}
        agendamentos={[appointment]}
        isLoading={false}
        error={null}
        onRefresh={vi.fn()}
        onEditAppointment={onEditAppointment}
      />,
    );

    fireEvent.click(screen.getByTestId('editar-agendamento-booking-today'));

    expect(onEditAppointment).toHaveBeenCalledWith(appointment);
  });

  it('permite marcar como realizado um atendimento confirmado cujo horário já terminou', () => {
    const appointment = agendamentoEncerrado();
    const onCompleteAppointment = vi.fn();
    render(
      <AdminAgendaCalendario
        bloqueios={[]}
        agendamentos={[appointment]}
        isLoading={false}
        error={null}
        onRefresh={vi.fn()}
        onCompleteAppointment={onCompleteAppointment}
      />,
    );

    const appointmentDate = new Date(appointment.dataHoraInicio);
    const appointmentDateKey = `${appointmentDate.getFullYear()}-${String(appointmentDate.getMonth() + 1).padStart(2, '0')}-${String(appointmentDate.getDate()).padStart(2, '0')}`;
    fireEvent.click(screen.getByTestId(`calendar-day-${appointmentDateKey}`));

    fireEvent.click(screen.getByTestId('concluir-agendamento-booking-past'));

    expect(onCompleteAppointment).toHaveBeenCalledWith(appointment);
  });

  it('não oferece conclusão para atendimentos futuros', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 5, 10, 9, 0, 0, 0));
      const appointment = agendamentoHoje();
      const onCompleteAppointment = vi.fn();
      render(
        <AdminAgendaCalendario
          bloqueios={[]}
          agendamentos={[appointment]}
          isLoading={false}
          error={null}
          onRefresh={vi.fn()}
          onCompleteAppointment={onCompleteAppointment}
        />,
      );

      expect(screen.getByTestId('calendar-appointment-booking-today')).toBeInTheDocument();
      expect(screen.queryByTestId('concluir-agendamento-booking-today')).not.toBeInTheDocument();
      expect(onCompleteAppointment).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('marca em cinza a folga ativa de dia inteiro e informa o motivo', () => {
    const today = new Date();
    const data = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const block: BloqueioAgenda = {
      id: 'block-medico',
      tipo: 'unico',
      data,
      horaInicio: '00:00',
      horaFim: '23:59',
      diaInteiro: true,
      motivo: 'Consulta médica',
      profissionalId: 'default',
      ativo: true,
      criadoPor: 'admin-1',
      criadoEm: new Date().toISOString(),
    };

    render(
      <AdminAgendaCalendario
        agendamentos={[]}
        bloqueios={[block]}
        isLoading={false}
        error={null}
        onRefresh={vi.fn()}
      />,
    );

    const dayCell = screen.getByTestId(`calendar-day-${data}`);
    expect(dayCell).toHaveClass('bg-slate-100');
    expect(dayCell).toHaveTextContent('Folga');
    expect(dayCell).toHaveAccessibleName(/bloqueado: Consulta médica/);
    expect(screen.getByTestId('calendar-day-blocks')).toHaveTextContent('Consulta médica');
  });

  it('não pinta como folga bloqueios inativos ou parciais', () => {
    const today = new Date();
    const data = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const blocks: BloqueioAgenda[] = [
      {
        id: 'block-inactive',
        tipo: 'unico',
        data,
        horaInicio: '00:00',
        horaFim: '23:59',
        diaInteiro: true,
        motivo: 'Bloqueio pausado',
        profissionalId: 'default',
        ativo: false,
        criadoPor: 'admin-1',
        criadoEm: new Date().toISOString(),
      },
      {
        id: 'block-partial',
        tipo: 'unico',
        data,
        horaInicio: '12:00',
        horaFim: '13:00',
        diaInteiro: false,
        motivo: 'Compromisso',
        profissionalId: 'default',
        ativo: true,
        criadoPor: 'admin-1',
        criadoEm: new Date().toISOString(),
      },
    ];

    render(
      <AdminAgendaCalendario
        agendamentos={[]}
        bloqueios={blocks}
        isLoading={false}
        error={null}
        onRefresh={vi.fn()}
      />,
    );

    const dayCell = screen.getByTestId(`calendar-day-${data}`);
    expect(dayCell).not.toHaveClass('bg-slate-100');
    expect(dayCell).not.toHaveTextContent('Folga');
    expect(screen.queryByTestId('calendar-day-blocks')).not.toBeInTheDocument();
  });
});
