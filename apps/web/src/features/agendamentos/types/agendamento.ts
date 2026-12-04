export type StatusAgendamento =
  'confirmado' | 'pendente' | 'concluido' | 'cancelado' | 'em_andamento' | 'reagendado' | 'falta';

export interface Agendamento {
  id: string;
  clienteId?: string;
  servicoId?: string;
  creditoAgendamentoOrigemId?: string;
  servicoNome: string;
  servicoCategoria: string;
  duracaoMinutos: number;
  profissionalId?: string;
  profissionalNome: string;
  dataHoraIso: string;
  reservaExpiraEm?: string;
  dataFormatada: string;
  horarioFormatado: string;
  valorTotal: number;
  sinalPago: number;
  creditoAplicadoAoSinal?: number;
  statusPagamento?:
    'pendente' | 'pago' | 'recusado' | 'cancelado' | 'estornado' | 'expirado' | 'isento';
  status: StatusAgendamento;
  imagemUrl?: string;
  observacao?: string;
}
