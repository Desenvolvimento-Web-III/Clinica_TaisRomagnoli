import type { Agendamento } from '@/features/agendamentos/types/agendamento';

type PersistedBooking = Pick<
  Agendamento,
  | 'id'
  | 'servicoId'
  | 'servicoNome'
  | 'servicoCategoria'
  | 'duracaoMinutos'
  | 'profissionalId'
  | 'profissionalNome'
  | 'dataHoraIso'
  | 'dataFormatada'
  | 'horarioFormatado'
  | 'valorTotal'
  | 'sinalPago'
  | 'status'
  | 'creditoAgendamentoOrigemId'
>;

const STORAGE_PREFIX = 'clinica:pending-pix:';

function storageKey(uid: string) {
  return `${STORAGE_PREFIX}${uid}`;
}

export function savePendingPixBooking(storage: Storage, uid: string, booking: Agendamento): void {
  const persisted: PersistedBooking = {
    id: booking.id,
    servicoId: booking.servicoId,
    servicoNome: booking.servicoNome,
    servicoCategoria: booking.servicoCategoria,
    duracaoMinutos: booking.duracaoMinutos,
    profissionalId: booking.profissionalId,
    profissionalNome: booking.profissionalNome,
    dataHoraIso: booking.dataHoraIso,
    dataFormatada: booking.dataFormatada,
    horarioFormatado: booking.horarioFormatado,
    valorTotal: booking.valorTotal,
    sinalPago: booking.sinalPago,
    status: 'pendente',
    ...(booking.creditoAgendamentoOrigemId
      ? { creditoAgendamentoOrigemId: booking.creditoAgendamentoOrigemId }
      : {}),
  };
  try {
    storage.setItem(storageKey(uid), JSON.stringify(persisted));
  } catch {
    // Storage availability must not block server-side payment creation.
  }
}

export function readPendingPixBooking(storage: Storage, uid: string): Agendamento | null {
  let raw: string | null;
  try {
    raw = storage.getItem(storageKey(uid));
  } catch {
    return null;
  }
  if (!raw) return null;

  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const booking = value as Partial<PersistedBooking>;
    if (
      typeof booking.id !== 'string' ||
      typeof booking.servicoNome !== 'string' ||
      typeof booking.servicoCategoria !== 'string' ||
      typeof booking.duracaoMinutos !== 'number' ||
      typeof booking.profissionalNome !== 'string' ||
      typeof booking.dataHoraIso !== 'string' ||
      typeof booking.dataFormatada !== 'string' ||
      typeof booking.horarioFormatado !== 'string' ||
      typeof booking.valorTotal !== 'number' ||
      typeof booking.sinalPago !== 'number' ||
      booking.status !== 'pendente'
    ) {
      return null;
    }
    return booking as Agendamento;
  } catch {
    return null;
  }
}

export function clearPendingPixBooking(storage: Storage, uid: string): void {
  try {
    storage.removeItem(storageKey(uid));
  } catch {
    // Storage availability must not block the confirmed booking screen.
  }
}
