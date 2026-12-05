import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { AppShell } from '@/components/ui/AppShell';
import { useOptionalAuth } from '@/features/auth/auth-context';
import { AgendamentoCard } from '@/features/agendamentos/components/AgendamentoCard';
import { AgendamentoDetalhesModal } from '@/features/agendamentos/components/AgendamentoDetalhesModal';
import { CancelModal } from '@/features/agendamentos/components/CancelModal';
import { isPendingPaymentExpired } from '@/features/agendamentos/utils/pending-payment-deadline';
import {
  carregarAgendamentos,
  cancelarAgendamentoBackend,
  listarCreditosSinalDisponiveis,
} from '@/services/agendamentos-service';
import { savePendingPixBooking } from '@/services/pending-pix-booking';
import { buscarConfiguracoesGerais } from '@/services/clinic-settings-service';
import type { Agendamento, StatusAgendamento } from '@/features/agendamentos/types/agendamento';

type FiltroTab = 'todos' | StatusAgendamento;

const tabs: ReadonlyArray<{ id: FiltroTab; label: string }> = [
  { id: 'todos', label: 'Todos' },
  { id: 'confirmado', label: 'Confirmados' },
  { id: 'pendente', label: 'Pendentes' },
  { id: 'concluido', label: 'Concluídos' },
];

export function AgendamentosPage() {
  const auth = useOptionalAuth();
  const userId = auth?.currentUser?.uid ?? null;

  return <AgendamentosPageContent key={userId ?? 'guest'} userId={userId} />;
}

interface AgendamentosPageContentProps {
  userId: string | null;
}

function AgendamentosPageContent({ userId }: AgendamentosPageContentProps) {
  const navigate = useNavigate();
  const [agendamentos, setAgendamentos] = useState<Agendamento[]>([]);
  const [agoraMs, setAgoraMs] = useState(() => Date.now());
  const [creditoDisponivelEmCentavos, setCreditoDisponivelEmCentavos] = useState(0);
  const [whatsappClinica, setWhatsappClinica] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filtroAtivo, setFiltroAtivo] = useState<FiltroTab>('todos');
  const [agendamentoParaCancelar, setAgendamentoParaCancelar] = useState<Agendamento | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [agendamentoParaDetalhes, setAgendamentoParaDetalhes] = useState<Agendamento | null>(null);
  const [detalhesModalOpen, setDetalhesModalOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    const interval = window.setInterval(() => setAgoraMs(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    let ativo = true;
    buscarConfiguracoesGerais()
      .then((settings) => {
        if (ativo) setWhatsappClinica(settings.contatos?.whatsapp ?? '');
      })
      .catch(() => {
        if (ativo) setWhatsappClinica('');
      });
    carregarAgendamentos(userId)
      .then((res) => {
        if (!ativo) return;
        setAgendamentos(res.agendamentos);
        setLoadError(res.erro ?? null);
      })
      .finally(() => {
        if (ativo) setLoading(false);
      });
    if (userId) {
      listarCreditosSinalDisponiveis(userId)
        .then((creditos) => {
          if (!ativo) return;
          const saldo = creditos.reduce(
            (total, credito) =>
              total +
              Number(credito.creditoRestanteEmCentavos ?? credito.valorSinalEmCentavos ?? 0),
            0,
          );
          setCreditoDisponivelEmCentavos(saldo);
        })
        .catch(() => {
          if (ativo) setCreditoDisponivelEmCentavos(0);
        });
    }
    return () => {
      ativo = false;
    };
  }, [userId]);

  const mostrarToast = (mensagem: string) => {
    setToastMessage(mensagem);
    window.setTimeout(() => setToastMessage(null), 4000);
  };

  const handleConfirmarCancelamento = async (agendamentoId: string, motivo?: string) => {
    const res = await cancelarAgendamentoBackend({ agendamentoId, motivo });
    if (!res.sucesso || !res.dados) {
      mostrarToast(res.erro || 'Não foi possível cancelar o agendamento.');
      return;
    }
    const atualizado = res.dados;
    setAgendamentos((current) =>
      current.map((item) =>
        item.id === agendamentoId
          ? {
              ...item,
              status: 'cancelado' as const,
              observacao: atualizado.observacoes ?? item.observacao,
            }
          : item,
      ),
    );
    mostrarToast(
      atualizado.sinalRetido
        ? 'Agendamento cancelado. O sinal foi retido conforme a regra de cancelamento.'
        : 'Agendamento cancelado com sucesso.',
    );
  };

  const hoje = new Date(agoraMs);
  const inicioHoje = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
  const agendamentosVisiveis = agendamentos.filter((item) => {
    if (item.status === 'cancelado' || item.statusPagamento === 'expirado') return false;
    if (isPendingPaymentExpired(item, agoraMs)) return false;
    const dataAgendamento = new Date(item.dataHoraIso);
    if (Number.isNaN(dataAgendamento.getTime())) return false;
    dataAgendamento.setHours(0, 0, 0, 0);
    return dataAgendamento >= inicioHoje;
  });
  const agendamentosFiltrados = agendamentosVisiveis.filter(
    (item) => filtroAtivo === 'todos' || item.status === filtroAtivo,
  );

  const contarPorStatus = (status: FiltroTab) =>
    status === 'todos'
      ? agendamentosVisiveis.length
      : agendamentosVisiveis.filter((item) => item.status === status).length;

  return (
    <AppShell
      activeTab="agendamentos"
      eyebrow="Sua rotina de cuidado"
      title="Meus Agendamentos"
      description="Acompanhe horários, pagamentos e regras de cada sessão em um só lugar."
      headerAside={
        <button
          type="button"
          data-testid="novo-agendamento-fab"
          onClick={() => navigate('/servicos')}
          className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-white px-5 py-3 text-sm font-semibold text-[var(--color-brand-deep)] shadow-[var(--shadow-card)] transition-colors hover:bg-[var(--color-brand-soft)] md:w-auto"
        >
          <svg
            aria-hidden="true"
            className="h-5 w-5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path strokeLinecap="round" d="M12 5v14M5 12h14" />
          </svg>
          Novo agendamento
        </button>
      }
    >
      {toastMessage && (
        <div
          role="status"
          data-testid="toast-feedback"
          className="fixed left-1/2 top-24 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-bg)] px-4 py-3 text-center text-sm font-semibold text-[var(--color-success-text)] shadow-[var(--shadow-elevated)]"
        >
          {toastMessage}
        </div>
      )}

      <section aria-labelledby="appointment-filter-title">
        {creditoDisponivelEmCentavos > 0 && (
          <div
            data-testid="credito-disponivel-resumo"
            className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-emerald-900"
          >
            <div>
              <p className="text-sm font-semibold">Crédito disponível para o próximo sinal</p>
              <p className="text-xs text-emerald-800">Você pode usar esse saldo ao agendar.</p>
            </div>
            <strong className="text-base">
              {new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
                creditoDisponivelEmCentavos / 100,
              )}
            </strong>
          </div>
        )}
        <div className="mb-5 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 id="appointment-filter-title" className="text-lg/7 font-semibold">
              Seus horários
            </h2>
            <p className="mt-1 text-sm/5 text-[var(--color-text-secondary)]">
              Use os filtros para encontrar rapidamente cada atendimento.
            </p>
          </div>
          <p className="text-sm font-medium text-[var(--color-text-secondary)]">
            {agendamentosFiltrados.length}{' '}
            {agendamentosFiltrados.length === 1 ? 'agendamento' : 'agendamentos'}
          </p>
        </div>

        <div
          aria-label="Filtro de agendamentos"
          role="group"
          className="-mx-4 mb-6 flex gap-2 overflow-x-auto px-4 pb-2 sm:mx-0 sm:flex-wrap sm:px-0"
        >
          {tabs.map((tab) => {
            const isActive = filtroAtivo === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`tab-${tab.id}`}
                aria-pressed={isActive}
                onClick={() => setFiltroAtivo(tab.id)}
                className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors ${
                  isActive
                    ? 'border-[var(--color-brand-strong)] bg-[var(--color-brand-strong)] text-white'
                    : 'border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)] hover:border-[var(--color-brand-primary)] hover:text-[var(--color-brand-deep)]'
                }`}
              >
                {tab.label}
                <span
                  className={`rounded-full px-2 py-0.5 text-xs ${isActive ? 'bg-white/20' : 'bg-[var(--color-brand-soft)] text-[var(--color-brand-deep)]'}`}
                >
                  {contarPorStatus(tab.id)}
                </span>
              </button>
            );
          })}
        </div>

        {loadError ? (
          <p
            role="alert"
            className="mb-4 rounded-xl border border-[var(--color-error-border)] bg-[var(--color-error-bg)] p-3 text-sm text-[var(--color-error-text)]"
          >
            {loadError}
          </p>
        ) : null}
        {loading ? (
          <p role="status">Carregando agendamentos…</p>
        ) : agendamentosFiltrados.length === 0 ? (
          <div
            data-testid="empty-agendamentos-state"
            className="flex min-h-64 flex-col items-center justify-center rounded-[var(--radius-xl)] border border-dashed border-[var(--color-brand-primary)] bg-[var(--color-brand-soft)] p-8 text-center"
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white text-[var(--color-brand-deep)] shadow-[var(--shadow-card)]">
              <svg
                aria-hidden="true"
                className="h-7 w-7"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2Z"
                />
              </svg>
            </div>
            <h3 className="mt-4 text-base/6 font-semibold">Nenhum agendamento encontrado</h3>
            <p className="mt-2 max-w-sm text-sm/5 text-[var(--color-text-secondary)]">
              {userId
                ? 'Não existem atendimentos nesta categoria no momento.'
                : 'Entre na sua conta para visualizar e acompanhar os seus agendamentos.'}
            </p>
            {!userId && (
              <button
                type="button"
                data-testid="empty-login-cta"
                onClick={() => navigate('/login')}
                className="mt-5 inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--color-brand-strong)] px-6 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[var(--color-brand-deep)]"
              >
                Entrar na conta
              </button>
            )}
          </div>
        ) : (
          <div data-testid="agendamentos-list" className="grid gap-5 lg:grid-cols-2">
            {agendamentosFiltrados.map((agendamento) => (
              <AgendamentoCard
                key={agendamento.id}
                agendamento={agendamento}
                whatsappClinica={whatsappClinica}
                onDetalhesClick={(item) => {
                  setAgendamentoParaDetalhes(item);
                  setDetalhesModalOpen(true);
                }}
                onCancelarClick={(item) => {
                  setAgendamentoParaCancelar(item);
                  setModalOpen(true);
                }}
                onReagendarClick={(item) => navigate(`/agendamentos/reagendar/${item.id}`)}
                onPagarSinalClick={(item) => {
                  if (!userId || !item.servicoId) return;
                  savePendingPixBooking(sessionStorage, userId, item);
                  navigate(`/agendar/${encodeURIComponent(item.servicoId)}`);
                }}
              />
            ))}
          </div>
        )}
      </section>

      <AgendamentoDetalhesModal
        agendamento={agendamentoParaDetalhes}
        isOpen={detalhesModalOpen}
        onClose={() => setDetalhesModalOpen(false)}
        whatsappClinica={whatsappClinica}
        onCancelarClick={(item) => {
          setAgendamentoParaCancelar(item);
          setModalOpen(true);
        }}
        onReagendarClick={(item) => navigate(`/agendamentos/reagendar/${item.id}`)}
      />

      <CancelModal
        agendamento={agendamentoParaCancelar}
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        onConfirm={handleConfirmarCancelamento}
      />
    </AppShell>
  );
}
