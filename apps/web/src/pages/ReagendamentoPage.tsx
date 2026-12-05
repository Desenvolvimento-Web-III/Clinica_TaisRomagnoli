import { useState, useMemo, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { AppShell } from '@/components/ui/AppShell';
import { useOptionalAuth } from '@/features/auth/auth-context';
import {
  alterarAgendamentoBackend,
  carregarAgendamentos,
  mapBackendAgendamentoToUi,
} from '@/services/agendamentos-service';
import {
  buscarHorariosFuncionamento,
  consultarHorariosDisponiveis,
} from '@/services/horarios-service';
import type { HorariosFuncionamento } from '@clinica/shared';
import type { Agendamento } from '@/features/agendamentos/types/agendamento';

const NOMES_MESES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

const DIAS_SEMANA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];

function formatarDataSelecionada(dataIso: string) {
  if (!dataIso) return { diaSemanaFormatado: '', dataCurta: '' };
  const data = new Date(`${dataIso}T12:00:00`);
  const diaSemanaFormatado = data.toLocaleDateString('pt-BR', { weekday: 'long' });
  return {
    diaSemanaFormatado: diaSemanaFormatado.charAt(0).toUpperCase() + diaSemanaFormatado.slice(1),
    dataCurta: data.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }),
  };
}

interface SeletorDataReagendamentoProps {
  dataSelecionada: string;
  hojeIso: string;
  diasAtivos: number[];
  onSelectData: (dataIso: string) => void;
}

function SeletorDataReagendamento({
  dataSelecionada,
  hojeIso,
  diasAtivos,
  onSelectData,
}: SeletorDataReagendamentoProps) {
  const [ano, mes] = dataSelecionada ? dataSelecionada.split('-').map(Number) : [];
  const [mesVisivel, setMesVisivel] = useState({
    ano: ano || Number(hojeIso.slice(0, 4)),
    mes: (mes || Number(hojeIso.slice(5, 7))) - 1,
  });
  const hojeAno = Number(hojeIso.slice(0, 4));
  const hojeMes = Number(hojeIso.slice(5, 7)) - 1;
  const podeVoltar =
    mesVisivel.ano > hojeAno || (mesVisivel.ano === hojeAno && mesVisivel.mes > hojeMes);
  const primeiroDiaSemana = new Date(mesVisivel.ano, mesVisivel.mes, 1).getDay();
  const totalDiasMes = new Date(mesVisivel.ano, mesVisivel.mes + 1, 0).getDate();
  const dias = Array.from({ length: primeiroDiaSemana + totalDiasMes }, (_, indice) => {
    if (indice < primeiroDiaSemana) return null;
    const dia = indice - primeiroDiaSemana + 1;
    const dataIso = `${mesVisivel.ano}-${String(mesVisivel.mes + 1).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
    const diaSemana = new Date(mesVisivel.ano, mesVisivel.mes, dia).getDay();
    return {
      dia,
      dataIso,
      disponivel: dataIso >= hojeIso && diasAtivos.includes(diaSemana),
    };
  });

  const mudarMes = (direcao: -1 | 1) => {
    setMesVisivel((atual) => {
      const proximo = new Date(atual.ano, atual.mes + direcao, 1);
      return { ano: proximo.getFullYear(), mes: proximo.getMonth() };
    });
  };

  return (
    <div className="mt-4 rounded-2xl border border-[var(--color-border-default)] p-4">
      <div className="mb-3 flex items-center justify-between">
        <button
          type="button"
          aria-label="Mês anterior"
          disabled={!podeVoltar}
          onClick={() => mudarMes(-1)}
          className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--color-border-default)] disabled:opacity-30"
        >
          ‹
        </button>
        <h4 className="text-sm font-bold text-[var(--color-text-primary)]">
          {NOMES_MESES[mesVisivel.mes]} de {mesVisivel.ano}
        </h4>
        <button
          type="button"
          aria-label="Próximo mês"
          onClick={() => mudarMes(1)}
          className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--color-border-default)]"
        >
          ›
        </button>
      </div>
      <div className="mb-2 grid grid-cols-7 gap-1 text-center text-xs font-bold text-[var(--color-text-secondary)]">
        {DIAS_SEMANA.map((dia, indice) => (
          <span key={`${dia}-${indice}`}>{dia}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1.5 text-center text-sm">
        {dias.map((item, indice) =>
          item ? (
            <button
              key={item.dataIso}
              type="button"
              data-testid={`data-option-${item.dataIso}`}
              aria-label={`Selecionar ${item.dataIso}`}
              aria-pressed={dataSelecionada === item.dataIso}
              disabled={!item.disponivel}
              onClick={() => onSelectData(item.dataIso)}
              className={`flex h-10 items-center justify-center rounded-xl font-semibold transition-colors ${
                !item.disponivel
                  ? 'cursor-not-allowed bg-slate-100 text-slate-300'
                  : dataSelecionada === item.dataIso
                    ? 'bg-[var(--color-brand-strong)] text-white shadow-sm'
                    : 'border border-[var(--color-border-default)] bg-white hover:bg-[var(--color-brand-soft)]'
              }`}
            >
              {item.dia}
            </button>
          ) : (
            <span key={`vazio-${indice}`} className="h-10" />
          ),
        )}
      </div>
    </div>
  );
}

const configuracaoHorariosVazia: HorariosFuncionamento = {
  intervaloPadraoMinutos: 30,
  dias: Array.from({ length: 7 }, (_, dia) => ({
    dia,
    ativo: false,
    turnos: [],
    intervaloMinutos: 30,
    intervalosManutencao: [],
  })),
};

export function ReagendamentoPage() {
  const auth = useOptionalAuth();
  const userId = auth?.currentUser?.uid ?? null;

  return <ReagendamentoPageContent key={userId ?? 'guest'} userId={userId} />;
}

interface ReagendamentoPageContentProps {
  userId: string | null;
}

function ReagendamentoPageContent({ userId }: ReagendamentoPageContentProps) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [agendamentosLocais, setAgendamentosLocais] = useState<Agendamento[]>([]);
  const [carregandoAgendamentos, setCarregandoAgendamentos] = useState(true);
  const [configuracaoHorarios, setConfiguracaoHorarios] = useState(configuracaoHorariosVazia);
  const [gradeHorarios, setGradeHorarios] = useState<{
    data: string;
    horarios: string[];
    erro: string | null;
  }>({ data: '', horarios: [], erro: null });
  const [erroReagendamento, setErroReagendamento] = useState<string | null>(null);
  const agora = useMemo(() => new Date(), []);
  const hojeIso = useMemo(() => {
    const y = agora.getFullYear();
    const m = String(agora.getMonth() + 1).padStart(2, '0');
    const d = String(agora.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }, [agora]);

  const agendamentoAtual = useMemo(() => {
    if (!userId) return undefined;
    return id ? agendamentosLocais.find((item) => item.id === id) : agendamentosLocais[0];
  }, [agendamentosLocais, id, userId]);

  useEffect(() => {
    let ativo = true;
    carregarAgendamentos(userId)
      .then((resultado) => {
        if (ativo) setAgendamentosLocais(resultado.agendamentos);
      })
      .finally(() => {
        if (ativo) setCarregandoAgendamentos(false);
      });
    return () => {
      ativo = false;
    };
  }, [userId]);

  useEffect(() => {
    let ativo = true;
    buscarHorariosFuncionamento(agendamentoAtual?.profissionalId)
      .then((config) => {
        if (ativo) setConfiguracaoHorarios(config);
      })
      .catch(() => {
        if (ativo) setErroReagendamento('Não foi possível carregar os horários da clínica.');
      });
    return () => {
      ativo = false;
    };
  }, [agendamentoAtual?.profissionalId]);

  const diasAtivos = useMemo(
    () =>
      configuracaoHorarios.dias
        .filter((dia) => dia.ativo && dia.turnos.length > 0)
        .map((dia) => dia.dia),
    [configuracaoHorarios],
  );
  const primeiraDataDisponivel = useMemo(() => {
    for (let deslocamento = 0; deslocamento < 366; deslocamento += 1) {
      const data = new Date(`${hojeIso}T12:00:00`);
      data.setDate(data.getDate() + deslocamento);
      if (diasAtivos.includes(data.getDay())) {
        const ano = data.getFullYear();
        const mes = String(data.getMonth() + 1).padStart(2, '0');
        const dia = String(data.getDate()).padStart(2, '0');
        return `${ano}-${mes}-${dia}`;
      }
    }
    return '';
  }, [diasAtivos, hojeIso]);
  const [dataSelecionada, setDataSelecionada] = useState<string>(hojeIso);
  const dataSelecionadaEfetiva =
    dataSelecionada >= hojeIso &&
    diasAtivos.includes(new Date(`${dataSelecionada}T12:00:00`).getDay())
      ? dataSelecionada
      : primeiraDataDisponivel;

  const [horarioSelecionadoRaw, setHorarioSelecionado] = useState<string>('');
  const agendamentoId = agendamentoAtual?.id;
  const duracaoMinutos = agendamentoAtual?.duracaoMinutos;
  const servicoId = agendamentoAtual?.servicoId;
  const profissionalId = agendamentoAtual?.profissionalId;

  useEffect(() => {
    if (!dataSelecionadaEfetiva || !agendamentoId || !duracaoMinutos) return;

    let ativo = true;
    consultarHorariosDisponiveis({
      data: dataSelecionadaEfetiva,
      duracaoMinutos,
      servicoId,
      profissionalId,
    })
      .then((disponibilidade) => {
        if (!ativo) return;
        const horarios = disponibilidade.horarios;
        setGradeHorarios({ data: dataSelecionadaEfetiva, horarios, erro: null });
        setHorarioSelecionado(horarios[0] || '');
      })
      .catch(() => {
        if (ativo) {
          setGradeHorarios({
            data: dataSelecionadaEfetiva,
            horarios: [],
            erro: 'Não foi possível consultar os horários. Tente novamente.',
          });
        }
      });

    return () => {
      ativo = false;
    };
  }, [dataSelecionadaEfetiva, agendamentoId, duracaoMinutos, servicoId, profissionalId]);

  const carregandoHorarios =
    Boolean(dataSelecionadaEfetiva && agendamentoId) &&
    gradeHorarios.data !== dataSelecionadaEfetiva;
  const horariosDisponiveis =
    gradeHorarios.data === dataSelecionadaEfetiva ? gradeHorarios.horarios : [];
  const erroDisponibilidade =
    gradeHorarios.data === dataSelecionadaEfetiva ? gradeHorarios.erro : null;

  // Horário efetivo selecionado garantindo que seja um dos slots disponíveis
  const horarioSelecionado = horariosDisponiveis.includes(horarioSelecionadoRaw)
    ? horarioSelecionadoRaw
    : horariosDisponiveis[0] || '';

  const [motivo, setMotivo] = useState<string>('');
  const [isSucesso, setIsSucesso] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  if (carregandoAgendamentos) {
    return (
      <AppShell activeTab="agendamentos" title="Carregando agendamento">
        <p role="status">Consultando seus dados no Firebase…</p>
      </AppShell>
    );
  }

  if (!agendamentoAtual) {
    return (
      <AppShell
        activeTab="agendamentos"
        eyebrow="Agendamentos"
        title="Agendamento Não Encontrado"
        description="Não foi possível carregar as informações do agendamento solicitado."
      >
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <p className="text-base text-[var(--color-text-secondary)]">
            O agendamento procurado não existe ou foi removido.
          </p>
          <Link
            to="/agendamentos"
            className="mt-6 inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--color-brand-strong)] px-6 text-sm font-semibold text-white transition-colors hover:bg-[var(--color-brand-deep)]"
          >
            Voltar para Agendamentos
          </Link>
        </div>
      </AppShell>
    );
  }

  const diaObjeto = formatarDataSelecionada(dataSelecionadaEfetiva);

  const handleConfirmarReagendamento = async () => {
    if (!agendamentoAtual || !horarioSelecionado || dataSelecionadaEfetiva < hojeIso) return;
    setSubmitting(true);
    setErroReagendamento(null);

    const novaDataHoraInicioIso = new Date(
      `${dataSelecionadaEfetiva}T${horarioSelecionado}:00`,
    ).toISOString();
    if (new Date(novaDataHoraInicioIso).getTime() < Date.now()) {
      setSubmitting(false);
      setErroReagendamento('Escolha um horário futuro para reagendar.');
      return;
    }
    const resposta = await alterarAgendamentoBackend({
      agendamentoId: agendamentoAtual.id,
      novaDataHoraInicio: novaDataHoraInicioIso,
      motivo: motivo || undefined,
    });

    if (!resposta.sucesso || !resposta.dados) {
      setSubmitting(false);
      setErroReagendamento(resposta.erro || 'Não foi possível confirmar o reagendamento.');
      return;
    }

    const agendamentoAtualizado = mapBackendAgendamentoToUi(resposta.dados);
    setAgendamentosLocais((prev) => {
      return prev.map((item) =>
        item.id === agendamentoAtualizado.id ? agendamentoAtualizado : item,
      );
    });
    setSubmitting(false);
    setIsSucesso(true);
  };

  return (
    <AppShell
      activeTab="agendamentos"
      eyebrow="Reorganize sua agenda"
      title="Reagendar Atendimento"
      description="Escolha uma nova data e horário para a sua sessão sem perder o valor do sinal já pago."
    >
      <div className="mx-auto max-w-4xl space-y-6">
        {/* Botão Voltar */}
        <div>
          <button
            type="button"
            data-testid="voltar-agendamentos-btn"
            onClick={() => navigate('/agendamentos')}
            className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--color-brand-deep)] transition-colors hover:underline"
          >
            <svg
              className="h-4 w-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
            Voltar para Meus Agendamentos
          </button>
        </div>

        {/* Sucesso */}
        {isSucesso ? (
          <div
            data-testid="reagendamento-sucesso-card"
            className="rounded-[var(--radius-xl)] border border-[var(--color-success-border)] bg-[var(--color-success-bg)] p-6 sm:p-8 text-center shadow-[var(--shadow-elevated)]"
          >
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[var(--color-success-text)] text-white shadow-md">
              <svg
                className="h-8 w-8"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth="3"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h2 className="mt-4 text-xl font-bold text-[var(--color-success-text)] sm:text-2xl">
              Consulta Reagendada com Sucesso!
            </h2>
            <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
              Seu horário para <strong>{agendamentoAtual.servicoNome}</strong> foi atualizado.
            </p>

            <div className="mt-6 mx-auto max-w-md rounded-xl border border-[var(--color-border-default)] bg-white p-4 text-left shadow-sm">
              <div className="flex items-center justify-between border-b border-[var(--color-border-default)] pb-3">
                <span className="text-xs font-semibold uppercase text-[var(--color-text-secondary)]">
                  Novo Horário Confirmado
                </span>
                <span className="rounded-full bg-[var(--color-success-bg)] px-2.5 py-0.5 text-xs font-bold text-[var(--color-success-text)] border border-[var(--color-success-border)]">
                  Confirmado
                </span>
              </div>
              <div className="mt-3 space-y-2 text-sm">
                <p className="flex justify-between">
                  <span className="text-[var(--color-text-secondary)]">Serviço:</span>
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    {agendamentoAtual.servicoNome}
                  </span>
                </p>
                <p className="flex justify-between">
                  <span className="text-[var(--color-text-secondary)]">Profissional:</span>
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    {agendamentoAtual.profissionalNome}
                  </span>
                </p>
                <p className="flex justify-between">
                  <span className="text-[var(--color-text-secondary)]">Nova Data:</span>
                  <span className="font-semibold text-[var(--color-brand-deep)]">
                    {diaObjeto?.diaSemanaFormatado}, {diaObjeto?.dataCurta}
                  </span>
                </p>
                <p className="flex justify-between">
                  <span className="text-[var(--color-text-secondary)]">Novo Horário:</span>
                  <span className="font-semibold text-[var(--color-brand-deep)]">
                    {horarioSelecionado} ({agendamentoAtual.duracaoMinutos} min)
                  </span>
                </p>
                <p className="flex justify-between border-t border-[var(--color-border-default)] pt-2">
                  <span className="text-[var(--color-text-secondary)]">Sinal 30%:</span>
                  <span className="font-semibold text-[var(--color-success-text)]">
                    R$ {agendamentoAtual.sinalPago.toFixed(2).replace('.', ',')} (Reaproveitado)
                  </span>
                </p>
              </div>
            </div>

            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <button
                type="button"
                data-testid="voltar-aposterior-btn"
                onClick={() => navigate('/agendamentos')}
                className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--color-brand-strong)] px-6 py-2.5 text-sm font-semibold text-white shadow-md transition-colors hover:bg-[var(--color-brand-deep)]"
              >
                Ir para Meus Agendamentos
              </button>
            </div>
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-3">
            {/* Coluna Esquerda: Resumo do Agendamento Atual & Regra */}
            <div className="space-y-5 lg:col-span-1">
              {/* Card Agendamento Atual */}
              <div className="rounded-[var(--radius-lg)] border border-[var(--color-border-default)] bg-white p-5 shadow-[var(--shadow-card)]">
                <span className="inline-block rounded-lg bg-[var(--color-brand-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--color-brand-deep)]">
                  Agendamento Atual
                </span>
                <h3 className="mt-3 text-base font-bold text-[var(--color-text-primary)]">
                  {agendamentoAtual.servicoNome}
                </h3>
                <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                  Com {agendamentoAtual.profissionalNome}
                </p>

                <div className="mt-4 space-y-2 rounded-xl bg-[var(--color-canvas-neutral)] p-3 text-xs text-[var(--color-text-secondary)] border border-[var(--color-border-default)]">
                  <div className="flex items-center gap-2">
                    <svg
                      className="h-4 w-4 text-[var(--color-brand-deep)]"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
                      />
                    </svg>
                    <span>{agendamentoAtual.dataFormatada}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <svg
                      className="h-4 w-4 text-[var(--color-brand-deep)]"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                      />
                    </svg>
                    <span>
                      {agendamentoAtual.horarioFormatado} ({agendamentoAtual.duracaoMinutos} min)
                    </span>
                  </div>
                </div>

                <div className="mt-4 border-t border-[var(--color-border-default)] pt-3 text-xs space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-[var(--color-text-secondary)]">Valor total:</span>
                    <span className="font-semibold">
                      R$ {agendamentoAtual.valorTotal.toFixed(2).replace('.', ',')}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--color-text-secondary)]">Sinal de 30% pago:</span>
                    <span className="font-semibold text-[var(--color-success-text)]">
                      R$ {agendamentoAtual.sinalPago.toFixed(2).replace('.', ',')}
                    </span>
                  </div>
                </div>
              </div>

              {/* Card Regra de Antecedência */}
              <div className="rounded-[var(--radius-lg)] border border-[var(--color-info-border)] bg-[var(--color-info-bg)] p-4 text-xs text-[var(--color-info-text)] shadow-sm">
                <div className="flex items-start gap-2.5">
                  <svg
                    className="h-5 w-5 shrink-0 text-[var(--color-info-text)]"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                    />
                  </svg>
                  <div>
                    <h4 className="font-semibold">Regra de Reagendamento</h4>
                    <p className="mt-1 leading-relaxed">
                      Reagendamentos solicitados com pelo menos{' '}
                      <strong>3 horas de antecedência</strong> mantêm 100% do sinal pago para o novo
                      horário.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Coluna Direita: Seleção de Data, Horário e Confirmação */}
            <div className="space-y-6 lg:col-span-2">
              {/* Etapa 1: Seleção de Data */}
              <section className="rounded-[var(--radius-lg)] border border-[var(--color-border-default)] bg-white p-5 shadow-[var(--shadow-card)]">
                <h3 className="text-base font-bold text-[var(--color-text-primary)]">
                  1. Escolha a nova data
                </h3>
                <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                  Escolha uma data a partir de hoje. Dias sem atendimento aparecem desativados:
                </p>
                <SeletorDataReagendamento
                  dataSelecionada={dataSelecionadaEfetiva}
                  hojeIso={hojeIso}
                  diasAtivos={diasAtivos}
                  onSelectData={setDataSelecionada}
                />
              </section>

              {/* Etapa 2: Seleção de Horário */}
              <section className="rounded-[var(--radius-lg)] border border-[var(--color-border-default)] bg-white p-5 shadow-[var(--shadow-card)]">
                <h3 className="text-base font-bold text-[var(--color-text-primary)]">
                  2. Escolha o novo horário
                </h3>
                <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                  Horários disponíveis para {diaObjeto?.diaSemanaFormatado}, {diaObjeto?.dataCurta}:
                </p>

                {carregandoHorarios ? (
                  <p className="mt-4 rounded-xl bg-[var(--color-canvas-neutral)] p-4 text-center text-xs text-[var(--color-text-secondary)]">
                    Consultando a disponibilidade da clínica…
                  </p>
                ) : erroDisponibilidade ? (
                  <p
                    role="alert"
                    className="mt-4 rounded-xl bg-red-50 p-4 text-center text-xs text-red-700"
                  >
                    {erroDisponibilidade}
                  </p>
                ) : horariosDisponiveis.length === 0 ? (
                  <div className="mt-4 rounded-xl bg-[var(--color-canvas-neutral)] p-4 text-center text-xs text-[var(--color-text-secondary)]">
                    Nenhum horário disponível para esta data. Por favor, escolha outro dia.
                  </div>
                ) : (
                  <div className="mt-4 flex flex-wrap gap-2.5">
                    {horariosDisponiveis.map((horario) => {
                      const isSelected = horarioSelecionado === horario;
                      return (
                        <button
                          key={horario}
                          type="button"
                          data-testid={`horario-option-${horario}`}
                          onClick={() => setHorarioSelecionado(horario)}
                          className={`inline-flex min-h-11 min-w-24 items-center justify-center rounded-xl border px-4 py-2 text-sm font-semibold transition-all ${isSelected ? 'border-[var(--color-brand-strong)] bg-[var(--color-brand-strong)] text-white shadow-sm' : 'border-[var(--color-border-default)] bg-white text-[var(--color-text-primary)] hover:border-[var(--color-brand-primary)] hover:text-[var(--color-brand-deep)]'}`}
                        >
                          {horario}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Etapa 3: Motivo Opcional */}
              <section className="rounded-[var(--radius-lg)] border border-[var(--color-border-default)] bg-white p-5 shadow-[var(--shadow-card)]">
                <label
                  htmlFor="motivo-reagendamento"
                  className="block text-base font-bold text-[var(--color-text-primary)]"
                >
                  3. Motivo da alteração{' '}
                  <span className="text-xs font-normal text-[var(--color-text-secondary)]">
                    (opcional)
                  </span>
                </label>
                <textarea
                  id="motivo-reagendamento"
                  data-testid="motivo-input"
                  rows={2}
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  placeholder="Ex: Imprevisto pessoal ou incompatibilidade de agenda..."
                  className="mt-2 w-full rounded-xl border border-[var(--color-border-default)] bg-white p-3 text-sm focus:border-[var(--color-brand-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-brand-soft)]"
                />
              </section>

              {/* Etapa 4: Resumo Final & Confirmação */}
              <section className="rounded-[var(--radius-xl)] border border-[var(--color-brand-primary)] bg-[var(--color-brand-soft)] p-5 sm:p-6 shadow-[var(--shadow-elevated)]">
                <h3 className="text-base font-bold text-[var(--color-brand-deep)]">
                  Resumo do Reagendamento
                </h3>

                <div className="mt-3 space-y-2 rounded-xl bg-white p-4 text-xs sm:text-sm border border-[var(--color-border-default)]">
                  <div className="flex justify-between border-b border-[var(--color-border-default)] pb-2">
                    <span className="text-[var(--color-text-secondary)]">Horário Anterior:</span>
                    <span className="font-medium text-gray-500 line-through">
                      {agendamentoAtual.dataFormatada} às{' '}
                      {agendamentoAtual.horarioFormatado.split(' ')[0]}
                    </span>
                  </div>
                  <div className="flex justify-between border-b border-[var(--color-border-default)] pb-2">
                    <span className="text-[var(--color-text-secondary)]">Novo Horário:</span>
                    <span className="font-bold text-[var(--color-brand-deep)]">
                      {diaObjeto?.diaSemanaFormatado}, {diaObjeto?.dataCurta} às{' '}
                      {horarioSelecionado}
                    </span>
                  </div>
                  <div className="flex justify-between border-b border-[var(--color-border-default)] pb-2">
                    <span className="text-[var(--color-text-secondary)]">
                      Sinal 30% Reaproveitado:
                    </span>
                    <span className="font-bold text-[var(--color-success-text)]">
                      R$ {agendamentoAtual.sinalPago.toFixed(2).replace('.', ',')}
                    </span>
                  </div>
                  <div className="flex justify-between pt-1">
                    <span className="font-semibold text-[var(--color-text-primary)]">
                      Restante no Atendimento:
                    </span>
                    <span className="font-bold text-[var(--color-brand-strong)] text-base">
                      R${' '}
                      {(agendamentoAtual.valorTotal - agendamentoAtual.sinalPago)
                        .toFixed(2)
                        .replace('.', ',')}
                    </span>
                  </div>
                </div>

                {erroReagendamento && (
                  <p
                    role="alert"
                    className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
                  >
                    {erroReagendamento}
                  </p>
                )}

                <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
                  <button
                    type="button"
                    onClick={() => navigate('/agendamentos')}
                    className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--color-border-default)] bg-white px-5 py-2.5 text-sm font-semibold text-[var(--color-text-secondary)] transition-colors hover:bg-gray-50"
                  >
                    Cancelar
                  </button>

                  <button
                    type="button"
                    data-testid="confirmar-reagendamento-btn"
                    disabled={
                      submitting ||
                      carregandoHorarios ||
                      !horarioSelecionado ||
                      dataSelecionadaEfetiva < hojeIso
                    }
                    onClick={handleConfirmarReagendamento}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--color-brand-strong)] px-6 py-2.5 text-sm font-semibold text-white shadow-md transition-all hover:bg-[var(--color-brand-deep)] active:scale-95 disabled:opacity-50"
                  >
                    {submitting ? (
                      <>
                        <svg className="h-4 w-4 animate-spin" fill="none" viewBox="0 0 24 24">
                          <circle
                            className="opacity-25"
                            cx="12"
                            cy="12"
                            r="10"
                            stroke="currentColor"
                            strokeWidth="4"
                          />
                          <path
                            className="opacity-75"
                            fill="currentColor"
                            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                          />
                        </svg>
                        Processando...
                      </>
                    ) : (
                      'Confirmar Reagendamento'
                    )}
                  </button>
                </div>
              </section>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
