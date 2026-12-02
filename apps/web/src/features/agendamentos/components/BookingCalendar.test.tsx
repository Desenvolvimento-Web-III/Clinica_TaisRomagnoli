import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BookingCalendar } from './BookingCalendar';

function proximaTercaComQuartaNoMesmoMes(): { terca: string; quarta: string } {
  const hoje = new Date();
  hoje.setHours(12, 0, 0, 0);

  for (let diasAFrente = 1; diasAFrente <= 14; diasAFrente += 1) {
    const terca = new Date(hoje);
    terca.setDate(terca.getDate() + diasAFrente);
    const quarta = new Date(terca);
    quarta.setDate(quarta.getDate() + 1);
    if (terca.getDay() === 2 && terca.getMonth() === quarta.getMonth()) {
      const formatar = (data: Date) => {
        const mes = String(data.getMonth() + 1).padStart(2, '0');
        const dia = String(data.getDate()).padStart(2, '0');
        return `${data.getFullYear()}-${mes}-${dia}`;
      };
      return { terca: formatar(terca), quarta: formatar(quarta) };
    }
  }

  throw new Error('Não foi possível encontrar uma terça e quarta-feira futuras no mesmo mês.');
}

function renderCalendar(diasAtivosClinica: number[], dataSelecionada: string) {
  render(
    <BookingCalendar
      dataSelecionada={dataSelecionada}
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
    const datas = proximaTercaComQuartaNoMesmoMes();
    renderCalendar([1, 3, 4, 5, 6], datas.terca);

    expect(screen.getByTestId(`dia-indisponivel-${datas.terca}`)).toHaveAttribute(
      'title',
      'Dia indisponível (Folga da clínica)',
    );
    expect(screen.getByTestId(`dia-disponivel-${datas.quarta}`)).toBeInTheDocument();
  });

  it('libera no calendário um dia da semana habilitado pela configuração da clínica', () => {
    const { terca } = proximaTercaComQuartaNoMesmoMes();
    renderCalendar([1, 2, 3, 4, 5, 6], terca);

    expect(screen.getByTestId(`dia-disponivel-${terca}`)).toBeInTheDocument();
  });
});
