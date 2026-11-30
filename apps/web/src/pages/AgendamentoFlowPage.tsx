import { useState, useMemo, useEffect } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { AppShell } from '@/components/ui/AppShell';
import {
  avaliarBloqueioContraindicacao,
  type HorariosFuncionamento,
  type ResultadoAvaliacaoContraindicacao,
} from '@clinica/shared';
import { subscribeToServicesFromFirestore } from '@/features/services/service-firestore-repository';
import type { Service } from '@/features/services/types';
import { formatServiceDuration, formatServicePrice } from '@/features/services/formatters';
import { useOptionalAuth } from '@/features/auth/auth-context';
import { getUserDisplayName } from '@/features/auth/user-display';
import { BookingCalendar } from '@/features/agendamentos/components/BookingCalendar';
import { PixQrCode } from '@/features/agendamentos/components/PixQrCode';
import {
  mapBackendAgendamentoToUi,
  criarAgendamentoFirestore,
} from '@/services/agendamentos-service';
import { obterFichaAnamneseApi } from '@/services/anamnese-service';
import { fichaAnamneseSchema } from '@/features/anamnese/schemas/anamnese-schema';
import {
  buscarHorariosFuncionamento,
  consultarHorariosDisponiveis,
} from '@/services/horarios-service';
import {
  maskCardNumber,
  maskCardExpiry,
  maskCardCvv,
  maskCardHolderName,
  detectCardBrand,
  validateCreditCardForm,
  type CardValidationErrors,
} from '@/features/agendamentos/utils/payment-formatters';
import type { Agendamento } from '@/features/agendamentos/types/agendamento';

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

type FlowStep = 'calendario' | 'confirmacao' | 'pagamento' | 'concluido';
type MetodoPagamento = 'pix' | 'cartao' | 'boleto';

function calcularFimHorario(inicio: string, duracaoMin: number) {
  const parts = inicio.split(':');
  const h = Number(parts[0] ?? '0');
  const m = Number(parts[1] ?? '0');
  const totalMin = h * 60 + m + duracaoMin;
  const finalH = Math.floor(totalMin / 60) % 24;
  const finalM = totalMin % 60;
  return `${String(finalH).padStart(2, '0')}:${String(finalM).padStart(2, '0')}`;
}

function hojeIsoLocal(): string {
  const hoje = new Date();
  return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
}

export function AgendamentoFlowPage() {
  const { serviceId } = useParams<{ serviceId?: string }>();
  const navigate = useNavigate();
  const auth = useOptionalAuth();
  const currentUser = auth?.currentUser ?? null;

  // O serviço selecionado é obtido exclusivamente do catálogo persistido no Firestore.
  const [firestoreServices, setFirestoreServices] = useState<readonly Service[] | null>(null);

  useEffect(() => {
    const unsubscribe = subscribeToServicesFromFirestore((updatedServices) => {
      setFirestoreServices(updatedServices);
    });
    return () => unsubscribe();
  }, []);

  const selectedServiceId = serviceId ?? '';

  const servicoAtual = useMemo(() => {
    return (firestoreServices ?? []).find((service) => service.id === selectedServiceId);
  }, [firestoreServices, selectedServiceId]);

  // Estados do fluxo
  const [step, setStep] = useState<FlowStep>('calendario');
  const nomeCliente = currentUser ? getUserDisplayName(currentUser) : 'Entre na sua conta';
  const [configuracaoHorarios, setConfiguracaoHorarios] =
    useState<HorariosFuncionamento>(configuracaoHorariosVazia);
  const [dataSelecionada, setDataSelecionada] = useState<string>('');
  const [horarioSelecionado, setHorarioSelecionado] = useState<string>('');
  const [horariosBackendState, setHorariosBackendState] = useState<{
    key: string;
    slots: string[];
  } | null>(null);
  const [metodoPagamento, setMetodoPagamento] = useState<MetodoPagamento>('pix');
  const [novoAgendamentoCriado, setNovoAgendamentoCriado] = useState<Agendamento | null>(null);
  const [remoteAvaliacaoState, setRemoteAvaliacaoState] = useState<{
    uid: string;
    avaliacao: ResultadoAvaliacaoContraindicacao;
  } | null>(null);
  const [submittingAgendamento, setSubmittingAgendamento] = useState(false);
  const [erroAgendamento, setErroAgendamento] = useState<string | null>(null);
  const [configuracaoHorariosCarregada, setConfiguracaoHorariosCarregada] = useState(false);
  const [erroDisponibilidade, setErroDisponibilidade] = useState<string | null>(null);
  const [anamneseCompleta, setAnamneseCompleta] = useState<boolean | null>(null);

  useEffect(() => {
    let ativo = true;
    void buscarHorariosFuncionamento('prof-tais-romagnoli')
      .then((configuracao) => {
        if (!ativo) return;
        setConfiguracaoHorarios(configuracao);
        setConfiguracaoHorariosCarregada(true);
        setDataSelecionada((atual) => {
          const dataAtual = new Date(`${atual}T12:00:00`);
          const diaAtualEstaAberto = configuracao.dias.some(
            (dia) => dia.dia === dataAtual.getDay() && dia.ativo && dia.turnos.length > 0,
          );
          if (atual >= hojeIsoLocal() && diaAtualEstaAberto) return atual;

          const proximaData = new Date();
          if (proximaData.getHours() >= 18) proximaData.setDate(proximaData.getDate() + 1);
          for (let i = 0; i < 14; i += 1) {
            const diaAberto = configuracao.dias.some(
              (dia) => dia.dia === proximaData.getDay() && dia.ativo && dia.turnos.length > 0,
            );
            if (diaAberto) {
              return `${proximaData.getFullYear()}-${String(proximaData.getMonth() + 1).padStart(2, '0')}-${String(proximaData.getDate()).padStart(2, '0')}`;
            }
            proximaData.setDate(proximaData.getDate() + 1);
          }
          return atual;
        });
      })
      .catch(() => {
        if (ativo)
          setErroDisponibilidade('A clínica ainda não configurou os horários de funcionamento.');
      });
    return () => {
      ativo = false;
    };
  }, []);

  useEffect(() => {
    const uid = currentUser?.uid;
    if (!uid) {
      return;
    }

    let ativo = true;
    void obterFichaAnamneseApi(uid)
      .then((res) => {
        if (!ativo) return;
        const completa = Boolean(
          res.sucesso && res.dados && fichaAnamneseSchema.safeParse(res.dados).success,
        );
        setAnamneseCompleta(completa);
        if (completa && res.dados) {
          setRemoteAvaliacaoState({
            uid,
            avaliacao: avaliarBloqueioContraindicacao(res.dados),
          });
        }
      })
      .catch(() => {
        if (ativo) setAnamneseCompleta(false);
      });
    return () => {
      ativo = false;
    };
  }, [currentUser?.uid]);

  const avaliacaoContraindicacao = useMemo(() => {
    const uid = currentUser?.uid;
    if (!uid) {
      return null;
    }
    if (remoteAvaliacaoState?.uid === uid) {
      return remoteAvaliacaoState.avaliacao;
    }
    return null;
  }, [currentUser?.uid, remoteAvaliacaoState]);

  const duracaoAtual = servicoAtual?.durationMinutes ?? 0;
  const horariosQueryKey = `${dataSelecionada}|${selectedServiceId}|${duracaoAtual}|${novoAgendamentoCriado?.id ?? ''}`;

  useEffect(() => {
    let ativo = true;
    async function carregarHorarios() {
      if (!dataSelecionada || !servicoAtual) return;
      setErroDisponibilidade(null);
      try {
        const slots = await consultarHorariosDisponiveis({
          data: dataSelecionada,
          duracaoMinutos: duracaoAtual,
          servicoId: selectedServiceId,
        });
        if (ativo) setHorariosBackendState({ key: horariosQueryKey, slots });
      } catch (error) {
        if (ativo) {
          setHorariosBackendState({ key: horariosQueryKey, slots: [] });
          setErroDisponibilidade(
            error instanceof Error && error.message !== 'Failed to fetch'
              ? error.message
              : 'Não foi possível consultar a disponibilidade da agenda.',
          );
        }
      }
    }
    void carregarHorarios();
    return () => {
      ativo = false;
    };
  }, [dataSelecionada, selectedServiceId, duracaoAtual, horariosQueryKey, servicoAtual]);

  const horariosDisponiveis =
    horariosBackendState?.key === horariosQueryKey ? horariosBackendState.slots : [];
  const horariosCarregando = Boolean(
    dataSelecionada && servicoAtual && horariosBackendState?.key !== horariosQueryKey,
  );

  // Cartão de crédito state, máscaras e erros
  const [cartaoNumero, setCartaoNumero] = useState('');
  const [cartaoNome, setCartaoNome] = useState('');
  const [cartaoValidade, setCartaoValidade] = useState('');
  const [cartaoCvv, setCartaoCvv] = useState('');
  const [cardErrors, setCardErrors] = useState<CardValidationErrors>({});
  const [boletoCopiado, setBoletoCopiado] = useState(false);

  // Cálculos de valor
  const valorTotalReais = (servicoAtual?.priceInCents ?? 0) / 100;
  const valorSinalReais = Math.round(valorTotalReais * 0.3 * 100) / 100;
  const saldoRestanteReais = Math.round((valorTotalReais - valorSinalReais) * 100) / 100;

  const dataFormatadaTexto = new Date(`${dataSelecionada}T12:00:00`).toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: '2-digit',
    month: 'short',
  });

  const cardBrand = useMemo(() => detectCardBrand(cartaoNumero), [cartaoNumero]);

  const concluirSolicitacaoLocal = (agendamentoFinal: Agendamento) => {
    setNovoAgendamentoCriado(agendamentoFinal);
    setStep('concluido');
  };

  // Finalizar solicitação de agendamento e gravá-la diretamente no Firestore.
  const handleFinalizar = async () => {
    setErroAgendamento(null);
    if (!servicoAtual) {
      setErroAgendamento('O serviço não está disponível no catálogo.');
      return;
    }

    if (metodoPagamento === 'cartao') {
      const validation = validateCreditCardForm({
        numero: cartaoNumero,
        nome: cartaoNome,
        validade: cartaoValidade,
        cvv: cartaoCvv,
      });

      if (!validation.isValid) {
        setCardErrors(validation.errors);
        return;
      }
      setCardErrors({});
    }

    // A data e a hora selecionadas representam horário local. Não acrescente `Z`
    // manualmente: isso as reinterpretaria como UTC e poderia torná-las passadas
    // em dispositivos com fuso diferente.
    const dataHoraLocal = new Date(`${dataSelecionada}T${horarioSelecionado}:00`);
    const dataHoraLocalMs = dataHoraLocal.getTime();
    if (Number.isNaN(dataHoraLocalMs) || dataHoraLocalMs <= Date.now()) {
      setErroAgendamento(
        'Não é permitido realizar agendamento para uma data ou horário que já passou.',
      );
      return;
    }

    if (!currentUser?.uid) {
      setErroAgendamento('Entre na sua conta para salvar e confirmar o agendamento.');
      return;
    }

    const fichaAtual = await obterFichaAnamneseApi(currentUser.uid);
    if (
      !fichaAtual.sucesso ||
      !fichaAtual.dados ||
      !fichaAnamneseSchema.safeParse(fichaAtual.dados).success
    ) {
      setAnamneseCompleta(false);
      setErroAgendamento('Preencha sua ficha de anamnese antes de reservar qualquer serviço.');
      return;
    }

    const fimHora = calcularFimHorario(horarioSelecionado, servicoAtual.durationMinutes);
    const dataHoraInicioIso = dataHoraLocal.toISOString();

    setSubmittingAgendamento(true);
    try {
      const resposta = await criarAgendamentoFirestore({
        servicoId: servicoAtual.id,
        servicoNome: servicoAtual.name,
        duracaoMinutos: servicoAtual.durationMinutes,
        valorTotalEmCentavos: servicoAtual.priceInCents,
        dataHoraInicio: dataHoraInicioIso,
        metodoPagamento,
        profissionalId: 'prof-tais-romagnoli',
        profissionalNome: 'Tais Romagnoli',
      });

      if (!resposta.sucesso || !resposta.dados) {
        setErroAgendamento(
          resposta.erro || 'Não foi possível concluir a solicitação de agendamento.',
        );
        return;
      }

      const agendamentoFinal = {
        ...mapBackendAgendamentoToUi(resposta.dados),
        dataHoraIso: dataHoraInicioIso,
        horarioFormatado: `${horarioSelecionado} - ${fimHora}`,
      };
      concluirSolicitacaoLocal(agendamentoFinal);
    } finally {
      setSubmittingAgendamento(false);
    }
  };

  if (firestoreServices === null || (!configuracaoHorariosCarregada && !erroDisponibilidade)) {
    return (
      <AppShell activeTab="inicio" title="Carregando agendamento">
        <p role="status">Consultando os dados da clínica…</p>
      </AppShell>
    );
  }
  if (erroDisponibilidade && !configuracaoHorariosCarregada) {
    return (
      <AppShell activeTab="inicio" title="Agenda indisponível" description={erroDisponibilidade}>
        <Link to="/servicos">Voltar ao catálogo</Link>
      </AppShell>
    );
  }
  if (!servicoAtual) {
    return (
      <AppShell
        activeTab="inicio"
        title="Serviço indisponível"
        description="O serviço selecionado não foi encontrado no catálogo atual."
      >
        <Link to="/servicos">Voltar ao catálogo</Link>
      </AppShell>
    );
  }

  // ==========================================
  // TELA 1: CALENDÁRIO (SELEÇÃO DATA/HORA)
  // ==========================================
  if (step === 'calendario') {
    return (
      <>
        {anamneseCompleta !== true ? (
          <div
            role="alert"
            className="mx-auto mb-4 flex max-w-5xl items-center justify-between gap-4 rounded-xl border border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950"
          >
            <span>
              <strong>Ficha de anamnese não preenchida.</strong> Preencha antes de reservar qualquer
              serviço.
            </span>
            <Link className="shrink-0 font-semibold underline" to="/anamnese">
              Preencher ficha
            </Link>
          </div>
        ) : null}
        {erroDisponibilidade ? (
          <p
            role="alert"
            className="mx-auto max-w-5xl px-4 py-3 text-sm text-[var(--color-error-text)]"
          >
            {erroDisponibilidade}
          </p>
        ) : null}
        <BookingCalendar
          dataSelecionada={dataSelecionada}
          horarioSelecionado={horarioSelecionado}
          horariosDisponiveis={horariosDisponiveis}
          horariosCarregando={horariosCarregando}
          diasAtivosClinica={configuracaoHorarios.dias
            .filter((dia) => dia.ativo && dia.turnos.length > 0)
            .map((dia) => dia.dia)}
          onSelectData={(isoDate) => setDataSelecionada(isoDate)}
          onSelectHorario={(hora) => setHorarioSelecionado(hora)}
          onConfirmar={() => {
            if (anamneseCompleta !== true) {
              setErroAgendamento(
                'Preencha sua ficha de anamnese antes de reservar qualquer serviço.',
              );
              return;
            }
            if (!horarioSelecionado) return;
            const agora = new Date();
            const y = agora.getFullYear();
            const m = String(agora.getMonth() + 1).padStart(2, '0');
            const d = String(agora.getDate()).padStart(2, '0');
            const hojeIso = `${y}-${m}-${d}`;
            if (dataSelecionada < hojeIso) {
              return;
            }
            if (dataSelecionada === hojeIso) {
              const horaMinutoAtual = `${String(agora.getHours()).padStart(2, '0')}:${String(agora.getMinutes()).padStart(2, '0')}`;
              if (horarioSelecionado <= horaMinutoAtual) {
                return;
              }
            }
            setStep('confirmacao');
          }}
          onVoltar={() => navigate('/servicos')}
        />
      </>
    );
  }

  // ==========================================
  // TELA 4: PÁGINA DE CONFIRMAÇÃO (FUNDO VERDE)
  // ==========================================
  if (step === 'concluido') {
    return (
      <div
        data-testid="pagina-confirmacao-concluido"
        className="flex min-h-dvh flex-col justify-between bg-[#22C55E] p-6 text-white sm:p-10"
      >
        <div className="mx-auto flex w-full max-w-lg flex-1 flex-col items-center justify-center text-center">
          {/* Círculo Branco com Checkmark Verde */}
          <div className="relative mb-6 flex h-32 w-32 items-center justify-center rounded-full bg-white shadow-2xl ring-8 ring-white/20 sm:h-36 sm:w-36">
            <svg
              aria-hidden="true"
              className="h-16 w-16 text-[#22C55E] sm:h-20 sm:w-20"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="3.5"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>

          <h1 className="text-2xl font-black tracking-tight text-white sm:text-4xl">
            Solicitação registrada!
          </h1>

          <p className="mt-2 text-sm text-white/90 sm:text-base">
            Sua solicitação de horário foi recebida com sucesso.
          </p>

          {/* Card Resumo do Agendamento */}
          <div className="mt-6 w-full rounded-3xl border border-white/30 bg-white/20 p-5 text-left text-sm text-white backdrop-blur-md shadow-lg sm:p-6">
            <div className="space-y-3">
              <div className="flex justify-between border-b border-white/20 pb-2">
                <span className="text-white/80">Serviço:</span>
                <span className="font-bold text-white">
                  {novoAgendamentoCriado?.servicoNome || servicoAtual.name}
                </span>
              </div>
              <div className="flex justify-between border-b border-white/20 pb-2">
                <span className="text-white/80">Data e Horário:</span>
                <span className="font-bold text-white">
                  {dataFormatadaTexto} às {horarioSelecionado}
                </span>
              </div>
              <div className="flex justify-between border-b border-white/20 pb-2">
                <span className="text-white/80">Profissional:</span>
                <span className="font-bold text-white">Tais Romagnoli</span>
              </div>
              <div className="flex justify-between border-b border-white/20 pb-2">
                <span className="text-white/80">Sinal previsto (30%):</span>
                <span className="font-bold text-white">
                  {formatServicePrice(valorSinalReais * 100)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-white/80">Saldo no atendimento:</span>
                <span className="font-bold text-white">
                  {formatServicePrice(saldoRestanteReais * 100)}
                </span>
              </div>
            </div>
          </div>

          {avaliacaoContraindicacao?.bloqueado && (
            <div
              role="status"
              data-testid="aviso-concluido-liberacao-medica"
              className="mt-4 w-full rounded-2xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-4 text-left text-xs/5 text-[var(--color-warning-text)] shadow-sm sm:text-sm/6"
            >
              <p className="font-bold">Confirmação condicionada à liberação médica</p>
              <p className="mt-1">
                Seu agendamento permanece como pendente até que a clínica registre a aprovação da
                liberação médica na sua ficha de anamnese.
              </p>
            </div>
          )}
        </div>

        {/* Botões Inferiores */}
        <div className="mx-auto flex w-full max-w-lg flex-col gap-3 pt-6">
          <button
            type="button"
            data-testid="ver-meus-agendamentos-btn"
            onClick={() => navigate('/agendamentos')}
            className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-[var(--color-brand-strong)] px-6 py-3.5 text-sm font-bold text-white shadow-lg transition-all hover:bg-[var(--color-brand-deep)] active:scale-[0.98]"
          >
            Ver meus agendamentos
          </button>

          <button
            type="button"
            data-testid="voltar-para-servicos-btn"
            onClick={() => navigate('/servicos')}
            className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-[var(--color-brand-soft)] px-6 py-3.5 text-sm font-bold text-[var(--color-brand-deep)] shadow-md transition-all hover:bg-white active:scale-[0.98]"
          >
            Voltar para serviços
          </button>
        </div>
      </div>
    );
  }

  // ==========================================
  // TELA 3: PAGAMENTO (RESPONSIVO)
  // ==========================================
  if (step === 'pagamento') {
    return (
      <div className="min-h-dvh bg-[var(--color-canvas-neutral)] pb-16 text-[var(--color-text-primary)]">
        {/* Cabeçalho Roxo Curvo e Responsivo */}
        <header className="sticky top-0 z-30 bg-gradient-to-b from-[#8F75D0] to-[#7A60B8] pb-6 pt-4 text-white shadow-md backdrop-blur-md">
          <div className="mx-auto flex max-w-4xl items-center justify-between px-4 sm:px-6">
            <button
              type="button"
              data-testid="voltar-confirmacao-btn"
              onClick={() => setStep('confirmacao')}
              aria-label="Voltar para confirmação"
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20 text-white backdrop-blur-md transition-all hover:bg-white/30"
            >
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2.5}
                  d="M15 19l-7-7 7-7"
                />
              </svg>
            </button>
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Pagamento</h1>
            <div className="w-10" />
          </div>
        </header>

        <main className="mx-auto mt-6 max-w-4xl px-4 sm:px-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start lg:gap-8">
            {/* Coluna Esquerda: Stepper e Seleção de Método */}
            <div className="rounded-3xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-5 shadow-sm sm:p-6 lg:col-span-6">
              <div className="relative border-l-2 border-[var(--color-brand-primary)] pl-6 space-y-6">
                {/* Item 1: Valor Total */}
                <div className="relative">
                  <span className="absolute -left-[35px] top-0 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--color-brand-strong)] text-xs font-bold text-white shadow-sm">
                    1
                  </span>
                  <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-secondary)]">
                    Valor Total
                  </p>
                  <div
                    data-testid="valor-total-display"
                    className="mt-2 flex items-center justify-between rounded-2xl bg-[var(--color-brand-soft)] border border-[#DDD6FE] px-4 py-3.5"
                  >
                    <span className="text-sm font-semibold text-[var(--color-brand-deep)]">
                      Total do Serviço
                    </span>
                    <span className="text-lg font-bold text-[var(--color-brand-deep)]">
                      {formatServicePrice(servicoAtual.priceInCents)}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-[var(--color-text-secondary)]">
                    * Sinal de 30% ({formatServicePrice(valorSinalReais * 100)}) exigido para
                    confirmação da reserva.
                  </p>
                </div>

                {/* Item 2: Métodos de Pagamento */}
                <div className="relative">
                  <span className="absolute -left-[35px] top-0 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--color-brand-strong)] text-xs font-bold text-white shadow-sm">
                    2
                  </span>
                  <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-secondary)]">
                    Métodos de pagamento
                  </p>

                  {/* Seletor de Métodos */}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-testid="metodo-pix-btn"
                      onClick={() => setMetodoPagamento('pix')}
                      className={`inline-flex min-h-10 items-center justify-center rounded-full px-4 text-xs font-semibold transition-all ${
                        metodoPagamento === 'pix'
                          ? 'bg-[var(--color-brand-strong)] text-white shadow-sm'
                          : 'bg-[var(--color-brand-soft)] text-[var(--color-brand-deep)] hover:bg-[#DDD6FE]'
                      }`}
                    >
                      Pix
                    </button>

                    <button
                      type="button"
                      data-testid="metodo-cartao-btn"
                      onClick={() => setMetodoPagamento('cartao')}
                      className={`inline-flex min-h-10 items-center justify-center rounded-full px-4 text-xs font-semibold transition-all ${
                        metodoPagamento === 'cartao'
                          ? 'bg-[var(--color-brand-strong)] text-white shadow-sm'
                          : 'bg-[var(--color-brand-soft)] text-[var(--color-brand-deep)] hover:bg-[#DDD6FE]'
                      }`}
                    >
                      Cartão de Crédito
                    </button>

                    <button
                      type="button"
                      data-testid="metodo-boleto-btn"
                      onClick={() => setMetodoPagamento('boleto')}
                      className={`inline-flex min-h-10 items-center justify-center rounded-full px-4 text-xs font-semibold transition-all ${
                        metodoPagamento === 'boleto'
                          ? 'bg-[var(--color-brand-strong)] text-white shadow-sm'
                          : 'bg-[var(--color-brand-soft)] text-[var(--color-brand-deep)] hover:bg-[#DDD6FE]'
                      }`}
                    >
                      Boleto
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Coluna Direita: Detalhes do Método + Finalização */}
            <div className="space-y-4 lg:col-span-6">
              {metodoPagamento === 'pix' && (
                <PixQrCode valorFormatado={formatServicePrice(valorSinalReais * 100)} />
              )}

              {metodoPagamento === 'cartao' && (
                <div
                  data-testid="cartao-form-container"
                  className="space-y-4 rounded-3xl border border-[var(--color-border-default)] bg-white p-5 shadow-sm sm:p-6"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-brand-deep)]">
                      Dados do Cartão de Crédito
                    </p>
                    {cardBrand !== 'desconhecido' && (
                      <span
                        data-testid="cartao-bandeira-badge"
                        className="rounded-lg bg-[var(--color-brand-soft)] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-[var(--color-brand-deep)] border border-[#DDD6FE]"
                      >
                        {cardBrand}
                      </span>
                    )}
                  </div>

                  {/* Número do Cartão */}
                  <div>
                    <label
                      htmlFor="cartao-numero-input"
                      className="block text-xs font-semibold text-[var(--color-text-secondary)]"
                    >
                      Número do Cartão
                    </label>
                    <div className="relative mt-1">
                      <input
                        id="cartao-numero-input"
                        type="text"
                        inputMode="numeric"
                        placeholder="0000 0000 0000 0000"
                        value={cartaoNumero}
                        maxLength={19}
                        onChange={(e) => {
                          setCartaoNumero(maskCardNumber(e.target.value));
                          if (cardErrors.numero) {
                            setCardErrors((prev) => ({ ...prev, numero: undefined }));
                          }
                        }}
                        aria-invalid={!!cardErrors.numero}
                        aria-describedby={cardErrors.numero ? 'cartao-numero-error' : undefined}
                        className={`w-full rounded-xl border bg-[var(--color-canvas-neutral)] p-3 text-xs text-[var(--color-text-primary)] transition-colors focus:outline-none ${
                          cardErrors.numero
                            ? 'border-[var(--color-error-border)] focus:border-[var(--color-error-text)]'
                            : 'border-[var(--color-border-default)] focus:border-[var(--color-brand-primary)]'
                        }`}
                      />
                    </div>
                    {cardErrors.numero && (
                      <p
                        id="cartao-numero-error"
                        data-testid="cartao-numero-error"
                        className="mt-1 text-[11px] font-medium text-[var(--color-error-text)]"
                      >
                        {cardErrors.numero}
                      </p>
                    )}
                  </div>

                  {/* Nome do Titular */}
                  <div>
                    <label
                      htmlFor="cartao-nome-input"
                      className="block text-xs font-semibold text-[var(--color-text-secondary)]"
                    >
                      Nome impresso no Cartão
                    </label>
                    <input
                      id="cartao-nome-input"
                      type="text"
                      placeholder="NOME COMPLETO"
                      value={cartaoNome}
                      onChange={(e) => {
                        setCartaoNome(maskCardHolderName(e.target.value));
                        if (cardErrors.nome) {
                          setCardErrors((prev) => ({ ...prev, nome: undefined }));
                        }
                      }}
                      aria-invalid={!!cardErrors.nome}
                      aria-describedby={cardErrors.nome ? 'cartao-nome-error' : undefined}
                      className={`mt-1 w-full rounded-xl border bg-[var(--color-canvas-neutral)] p-3 text-xs uppercase text-[var(--color-text-primary)] transition-colors focus:outline-none ${
                        cardErrors.nome
                          ? 'border-[var(--color-error-border)] focus:border-[var(--color-error-text)]'
                          : 'border-[var(--color-border-default)] focus:border-[var(--color-brand-primary)]'
                      }`}
                    />
                    {cardErrors.nome && (
                      <p
                        id="cartao-nome-error"
                        data-testid="cartao-nome-error"
                        className="mt-1 text-[11px] font-medium text-[var(--color-error-text)]"
                      >
                        {cardErrors.nome}
                      </p>
                    )}
                  </div>

                  {/* Validade e CVV */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="cartao-validade-input"
                        className="block text-xs font-semibold text-[var(--color-text-secondary)]"
                      >
                        Validade (MM/AA)
                      </label>
                      <input
                        id="cartao-validade-input"
                        type="text"
                        inputMode="numeric"
                        placeholder="MM/AA"
                        value={cartaoValidade}
                        maxLength={5}
                        onChange={(e) => {
                          setCartaoValidade(maskCardExpiry(e.target.value));
                          if (cardErrors.validade) {
                            setCardErrors((prev) => ({ ...prev, validade: undefined }));
                          }
                        }}
                        aria-invalid={!!cardErrors.validade}
                        aria-describedby={cardErrors.validade ? 'cartao-validade-error' : undefined}
                        className={`mt-1 w-full rounded-xl border bg-[var(--color-canvas-neutral)] p-3 text-xs text-[var(--color-text-primary)] transition-colors focus:outline-none ${
                          cardErrors.validade
                            ? 'border-[var(--color-error-border)] focus:border-[var(--color-error-text)]'
                            : 'border-[var(--color-border-default)] focus:border-[var(--color-brand-primary)]'
                        }`}
                      />
                      {cardErrors.validade && (
                        <p
                          id="cartao-validade-error"
                          data-testid="cartao-validade-error"
                          className="mt-1 text-[11px] font-medium text-[var(--color-error-text)]"
                        >
                          {cardErrors.validade}
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="cartao-cvv-input"
                        className="block text-xs font-semibold text-[var(--color-text-secondary)]"
                      >
                        CVV
                      </label>
                      <input
                        id="cartao-cvv-input"
                        type="text"
                        inputMode="numeric"
                        placeholder="123"
                        value={cartaoCvv}
                        maxLength={4}
                        onChange={(e) => {
                          setCartaoCvv(maskCardCvv(e.target.value));
                          if (cardErrors.cvv) {
                            setCardErrors((prev) => ({ ...prev, cvv: undefined }));
                          }
                        }}
                        aria-invalid={!!cardErrors.cvv}
                        aria-describedby={cardErrors.cvv ? 'cartao-cvv-error' : undefined}
                        className={`mt-1 w-full rounded-xl border bg-[var(--color-canvas-neutral)] p-3 text-xs text-[var(--color-text-primary)] transition-colors focus:outline-none ${
                          cardErrors.cvv
                            ? 'border-[var(--color-error-border)] focus:border-[var(--color-error-text)]'
                            : 'border-[var(--color-border-default)] focus:border-[var(--color-brand-primary)]'
                        }`}
                      />
                      {cardErrors.cvv && (
                        <p
                          id="cartao-cvv-error"
                          data-testid="cartao-cvv-error"
                          className="mt-1 text-[11px] font-medium text-[var(--color-error-text)]"
                        >
                          {cardErrors.cvv}
                        </p>
                      )}
                    </div>
                  </div>

                  <p className="text-xs text-[var(--color-text-secondary)]">
                    * Cobrança imediata do sinal de {formatServicePrice(valorSinalReais * 100)}.
                  </p>
                </div>
              )}

              {metodoPagamento === 'boleto' && (
                <div
                  data-testid="boleto-info-container"
                  className="rounded-3xl border border-[var(--color-border-default)] bg-white p-5 text-center shadow-sm sm:p-6"
                >
                  <p className="text-sm font-bold text-[var(--color-brand-deep)]">
                    Boleto Bancário • {formatServicePrice(valorSinalReais * 100)}
                  </p>
                  <p className="mt-2 rounded-xl bg-[var(--color-canvas-neutral)] p-3 font-mono text-xs text-[var(--color-text-secondary)] break-all border border-[var(--color-border-default)]">
                    34191.79001 01043.510047 91020.150008 5 91450000005100
                  </p>

                  <div className="mt-3">
                    <button
                      type="button"
                      data-testid="copiar-boleto-btn"
                      onClick={() => {
                        navigator.clipboard?.writeText(
                          '34191.79001 01043.510047 91020.150008 5 91450000005100',
                        );
                        setBoletoCopiado(true);
                        setTimeout(() => setBoletoCopiado(false), 3000);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#DDD6FE] bg-[var(--color-brand-soft)] px-4 py-2 text-xs font-bold text-[var(--color-brand-deep)] transition hover:bg-white"
                    >
                      {boletoCopiado ? (
                        <>
                          <svg
                            className="h-4 w-4 text-emerald-600"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2.5}
                              d="M5 13l4 4L19 7"
                            />
                          </svg>
                          <span>Linha digitável copiada!</span>
                        </>
                      ) : (
                        <>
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
                              d="M8 7v8a2 2 0 002 2h6M8 7V5a2 2 0 012-2h4.586a1 1 0 01.707.293l4.414 4.414a1 1 0 01.293.707V15a2 2 0 01-2 2h-2M8 7H6a2 2 0 00-2 2v10a2 2 0 002 2h8a2 2 0 002-2v-2"
                            />
                          </svg>
                          <span>Copiar linha digitável</span>
                        </>
                      )}
                    </button>
                  </div>

                  <p className="mt-3 text-xs leading-relaxed text-[var(--color-text-secondary)]">
                    O boleto tem compensação de 1 a 3 dias úteis. A confirmação da reserva ocorre
                    após a liquidação.
                  </p>
                </div>
              )}

              {erroAgendamento && (
                <div
                  role="alert"
                  data-testid="erro-finalizar-agendamento"
                  className="rounded-2xl border border-[var(--color-error-border)] bg-[var(--color-error-bg)] p-4 text-xs/5 font-medium text-[var(--color-error-text)] sm:text-sm/6"
                >
                  {erroAgendamento}
                </div>
              )}

              {/* Botão Finalizar */}
              <div className="pt-2">
                <button
                  type="button"
                  data-testid="finalizar-agendamento-btn"
                  disabled={submittingAgendamento}
                  onClick={() => void handleFinalizar()}
                  className="inline-flex min-h-12 w-full items-center justify-center rounded-2xl bg-[var(--color-brand-strong)] px-6 py-3.5 text-sm font-bold text-white shadow-md transition-all hover:bg-[var(--color-brand-deep)] active:scale-[0.98] disabled:cursor-wait disabled:opacity-70"
                >
                  {submittingAgendamento ? 'Finalizando…' : 'Finalizar'}
                </button>
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // ====================================================
  // TELA 2: CONFIRMAÇÃO DO AGENDAMENTO (SOMENTE LEITURA)
  // ====================================================
  return (
    <div className="min-h-dvh bg-[var(--color-canvas-neutral)] pb-16 text-[var(--color-text-primary)]">
      {/* Cabeçalho Roxo Curvo e Responsivo */}
      <header className="sticky top-0 z-30 bg-gradient-to-b from-[#8F75D0] to-[#7A60B8] py-4 text-white shadow-md backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 sm:px-6">
          <button
            type="button"
            data-testid="voltar-calendario-topo-btn"
            onClick={() => setStep('calendario')}
            aria-label="Voltar para o calendário"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20 text-white backdrop-blur-md transition-all hover:bg-white/30"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2.5}
                d="M15 19l-7-7 7-7"
              />
            </svg>
          </button>
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
            Confirmação do Agendamento
          </h1>
          <div className="w-10" />
        </div>
      </header>

      <main className="mx-auto mt-6 max-w-4xl px-4 sm:px-6">
        {avaliacaoContraindicacao?.bloqueado && (
          <aside
            role="status"
            data-testid="aviso-liberacao-medica-agendamento"
            className="mb-6 flex flex-col gap-3 rounded-2xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-5 text-[var(--color-warning-text)] shadow-xs sm:flex-row sm:items-start sm:justify-between"
          >
            <div className="flex items-start gap-3">
              <svg
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-warning-text)]"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
              <div className="space-y-1.5 text-xs/5 sm:text-sm/6">
                <p className="font-bold">Liberação médica necessária antes da confirmação</p>
                <p>
                  Sua ficha de anamnese indica condições que exigem avaliação e liberação médica
                  prévia antes da confirmação do atendimento pela clínica.
                </p>
                {avaliacaoContraindicacao.contraindicacoes.length > 0 && (
                  <ul className="list-disc space-y-1 pl-5 text-xs font-medium">
                    {avaliacaoContraindicacao.contraindicacoes.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
            <Link
              to="/anamnese"
              className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl border border-[var(--color-warning-border)] bg-white px-4 py-2 text-xs font-semibold text-[var(--color-warning-text)] transition-colors hover:bg-[var(--color-warning-bg)]"
            >
              Revisar ficha de anamnese
            </Link>
          </aside>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start lg:gap-8">
          {/* Coluna Esquerda: Dados do Agendamento (Somente Leitura) */}
          <div className="space-y-4 rounded-3xl border border-[var(--color-border-default)] bg-[var(--color-surface)] p-5 shadow-sm sm:p-6 lg:col-span-7">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--color-brand-deep)]">
              Detalhes da Reserva
            </h2>

            {/* Nome do Cliente (Visualização) */}
            <div className="rounded-2xl border border-[#DDD6FE] bg-[var(--color-brand-soft)] p-4">
              <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-brand-deep)]">
                Nome do cliente
              </span>
              <p
                data-testid="nome-cliente-display"
                className="mt-1 text-sm font-bold text-[var(--color-text-primary)]"
              >
                {nomeCliente}
              </p>
            </div>

            {/* Profissional */}
            <div className="rounded-2xl border border-[#DDD6FE] bg-[var(--color-brand-soft)] p-4">
              <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-brand-deep)]">
                Profissional responsável
              </span>
              <p className="mt-1 text-sm font-bold text-[var(--color-text-primary)]">
                Tais Romagnoli
              </p>
            </div>

            {/* Serviço Escolhido */}
            <div className="rounded-2xl border border-[#DDD6FE] bg-[var(--color-brand-soft)] p-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-brand-deep)]">
                  Serviço escolhido
                </span>
                <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-bold text-[var(--color-brand-deep)] shadow-sm">
                  {formatServiceDuration(servicoAtual.durationMinutes)}
                </span>
              </div>
              <p className="mt-1 text-sm font-bold text-[var(--color-text-primary)]">
                {servicoAtual.name}
              </p>
              {servicoAtual.description && (
                <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                  {servicoAtual.description}
                </p>
              )}
            </div>

            {/* Data e Horário Escolhidos */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-2xl border border-[#DDD6FE] bg-[var(--color-brand-soft)] p-4">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-brand-deep)]">
                  Data escolhida
                </span>
                <p className="mt-1 text-sm font-bold text-[var(--color-text-primary)]">
                  {dataFormatadaTexto}
                </p>
              </div>

              <div className="rounded-2xl border border-[#DDD6FE] bg-[var(--color-brand-soft)] p-4">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-brand-deep)]">
                  Horário escolhido
                </span>
                <p className="mt-1 text-sm font-bold text-[var(--color-text-primary)]">
                  {horarioSelecionado} às{' '}
                  {calcularFimHorario(horarioSelecionado, servicoAtual.durationMinutes)}
                </p>
              </div>
            </div>
          </div>

          {/* Coluna Direita: Resumo Financeiro e Ações */}
          <div className="space-y-4 lg:col-span-5">
            {/* Card de Valores */}
            <div className="rounded-3xl border border-[var(--color-border-default)] bg-white p-5 shadow-sm sm:p-6">
              <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-brand-deep)]">
                Resumo de Valores
              </p>

              <div className="mt-4 space-y-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--color-text-secondary)]">Valor total da sessão:</span>
                  <span className="text-base font-extrabold text-[var(--color-brand-deep)]">
                    {formatServicePrice(servicoAtual.priceInCents)}
                  </span>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-[#DDD6FE] bg-[var(--color-brand-soft)] p-3.5">
                  <div>
                    <p className="text-xs font-bold text-[var(--color-brand-deep)]">
                      Sinal de 30% para reserva
                    </p>
                    <p className="text-[11px] text-[var(--color-text-secondary)]">
                      Pago agora para confirmação
                    </p>
                  </div>
                  <span className="text-base font-bold text-[var(--color-brand-deep)]">
                    {formatServicePrice(valorSinalReais * 100)}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-1 text-xs text-[var(--color-text-secondary)]">
                  <span>Saldo a acertar no atendimento:</span>
                  <span className="font-bold text-[var(--color-text-primary)]">
                    {formatServicePrice(saldoRestanteReais * 100)}
                  </span>
                </div>
              </div>
            </div>

            {/* Ações Inferiores */}
            <div className="flex flex-col gap-3 pt-2">
              <button
                type="button"
                data-testid="avancar-pagamento-btn"
                onClick={() => setStep('pagamento')}
                className="inline-flex min-h-12 w-full items-center justify-center rounded-2xl bg-[var(--color-brand-strong)] px-6 py-3.5 text-sm font-bold text-white shadow-md transition-all hover:bg-[var(--color-brand-deep)] active:scale-[0.98]"
              >
                Avançar para Pagamento
              </button>

              <button
                type="button"
                data-testid="voltar-btn"
                onClick={() => setStep('calendario')}
                className="inline-flex min-h-12 w-full items-center justify-center rounded-2xl border border-[#DDD6FE] bg-[var(--color-brand-soft)] px-6 py-3.5 text-sm font-bold text-[var(--color-brand-deep)] transition-all hover:bg-white active:scale-[0.98]"
              >
                Voltar ao Calendário
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
