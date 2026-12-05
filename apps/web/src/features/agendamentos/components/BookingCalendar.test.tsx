import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookingCalendar } from './BookingCalendar';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T12:00:00'));
});

afterEach(() => {
  vi.useRealTimers();
});

function renderCalendar(diasAtivosClinica: number[]) {
  render(
    <BookingCalendar
      dataSelecionada="2026-12-02"
      horarioSelecionado="10:00"
      horariosDisponiveis={['10:00']}
      diasAtivosClinica={diasAtivosClinica}
      onSelectData={vi.fn()}
      onSelectHorario={vi.fn()}
      onConfirmar={vi.fn()}
    />,
  );
}

describe('BookingCalendar', () => {
  it('desabilita os dias que não estão liberados na agenda da clínica', () => {
    renderCalendar([1, 3, 4, 5, 6]);

    expect(screen.getByTestId('dia-indisponivel-2026-12-01')).toHaveAttribute(
      'title',
      'Dia indisponível (Folga da clínica)',
    );
    expect(screen.getByTestId('dia-disponivel-2026-12-02')).toBeInTheDocument();
  });

  it('libera no calendário um dia da semana habilitado pela configuração da clínica', () => {
    renderCalendar([1, 2, 3, 4, 5, 6]);

    expect(screen.getByTestId('dia-disponivel-2026-12-01')).toBeInTheDocument();
  });

  it('exibe horários já agendados ou bloqueados como desativados para seleção', () => {
    const onSelectHorario = vi.fn();
    render(
      <BookingCalendar
        dataSelecionada="2026-12-02"
        horarioSelecionado="10:00"
        horariosDisponiveis={['10:00', '12:00']}
        horariosGradeDia={['10:00', '11:00', '12:00']}
        diasAtivosClinica={[1, 2, 3, 4, 5, 6]}
        onSelectData={vi.fn()}
        onSelectHorario={onSelectHorario}
        onConfirmar={vi.fn()}
      />,
    );

    const slotIndisponivel = screen.getByTestId('slot-hora-indisponivel-11:00');
    expect(slotIndisponivel).toBeDisabled();
    expect(slotIndisponivel).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('slot-hora-10:00')).toBeEnabled();
    expect(screen.getByTestId('slot-hora-12:00')).toBeEnabled();
  });

  it('exibe ao lado do calendário o motivo do bloqueio integral informado pela clínica', () => {
    render(
      <BookingCalendar
        dataSelecionada="2026-12-21"
        horarioSelecionado=""
        horariosDisponiveis={[]}
        motivosBloqueioDia={['Compromisso da clínica']}
        diasAtivosClinica={[1, 2, 3, 4, 5, 6]}
        onSelectData={vi.fn()}
        onSelectHorario={vi.fn()}
        onConfirmar={vi.fn()}
      />,
    );

    expect(screen.getByTestId('motivos-bloqueio-dia')).toHaveTextContent(
      'Motivo: Compromisso da clínica',
    );
  });
});
