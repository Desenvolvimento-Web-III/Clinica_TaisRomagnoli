import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { AppShell } from '@/components/ui/AppShell';
import {
  avaliarBloqueioContraindicacao,
  gerarHorariosDisponiveis,
  isFichaAnamneseCompleta,
  TEMPO_RESERVA_PIX_MINUTOS,
  type HorariosFuncionamento,
  type ResultadoAvaliacaoContraindicacao,
  type Agendamento as SharedAgendamento,
} from '@clinica/shared';
import { subscribeToServicesFromFirestore } from '@/features/services/service-firestore-repository';
import type { Service } from '@/features/services/types';
import {
  calculateServiceSinal,
  formatServiceDuration,
  formatServicePrice,
} from '@/features/services/formatters';
import { useOptionalAuth } from '@/features/auth/auth-context';
import { getUserDisplayName } from '@/features/auth/user-display';
import { BookingCalendar } from '@/features/agendamentos/components/BookingCalendar';
import { obterFichaAnamneseApi } from '@/services/anamnese-service';
import { PixQrCode } from '@/features/agendamentos/components/PixQrCode';
import {
  clearPendingPixBooking,
  readPendingPixBooking,
  savePendingPixBooking,
} from '@/services/pending-pix-booking';
import {
  consultarPixMercadoPago,
  solicitarPixMercadoPago,
  verificarCpfPerfilParaPix,
  type PixPaymentData,
} from '@/services/mercado-pago-pix-service';
import {
  mapBackendAgendamentoToUi,
  listarCreditosSinalDisponiveis,
  solicitarAgendamentoBackend,
} from '@/services/agendamentos-service';
import {
  buscarHorariosFuncionamento,
  consultarHorariosDisponiveis,
} from '@/services/horarios-service';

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
    motivosBloqueioDia: string[];
  } | null>(null);
  const [agendamentoAguardandoPix, setAgendamentoAguardandoPix] = useState<ReturnType<
    typeof mapBackendAgendamentoToUi
  > | null>(null);
  const [pixPayment, setPixPayment] = useState<PixPaymentData | null>(null);
  const [erroPagamento, setErroPagamento] = useState<string | null>(null);
  const [criandoPagamento, setCriandoPagamento] = useState(false);
  const [creditosSinal, setCreditosSinal] = useState<SharedAgendamento[]>([]);
  const [creditoSelecionadoId, setCreditoSelecionadoId] = useState('');
  const [creditoRestanteFinalEmCentavos, setCreditoRestanteFinalEmCentavos] = useState(0);
  const [remoteAvaliacaoState, setRemoteAvaliacaoState] = useState<{
    uid: string;
    avaliacao: ResultadoAvaliacaoContraindicacao;
  } | null>(null);
  const [configuracaoHorariosCarregada, setConfiguracaoHorariosCarregada] = useState(false);
  const [erroDisponibilidade, setErroDisponibilidade] = useState<string | null>(null);
  const [anamneseCompleta, setAnamneseCompleta] = useState<boolean | null>(null);
  const previousServiceIdRef = useRef(selectedServiceId);

  // React Router mantém o componente quando só muda o parâmetro da rota.
  // Descarte o estado local do Pix anterior ao trocar de serviço.
  useEffect(() => {
    if (previousServiceIdRef.current === selectedServiceId) return;
    previousServiceIdRef.current = selectedServiceId;
    setStep('calendario');
    setHorarioSelecionado('');
    setCreditoSelecionadoId('');
    setAgendamentoAguardandoPix(null);
    setPixPayment(null);
    setErroPagamento(null);
  }, [selectedServiceId]);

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
    const verificarAnamnese = () => {
      void obterFichaAnamneseApi(uid)
        .then((res) => {
          if (!ativo) return;
          const completa = Boolean(res.sucesso && res.dados && isFichaAnamneseCompleta(res.dados));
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
    };

    verificarAnamnese();
    window.addEventListener('anamnese:atualizada', verificarAnamnese);
    window.addEventListener('focus', verificarAnamnese);
    return () => {
      ativo = false;
      window.removeEventListener('anamnese:atualizada', verificarAnamnese);
      window.removeEventListener('focus', verificarAnamnese);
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

  const [disponibilidadeRefreshKey, setDisponibilidadeRefreshKey] = useState(0);
  const duracaoAtual = servicoAtual?.durationMinutes ?? 0;
  const horariosQueryKey = `${dataSelecionada}|${selectedServiceId}|${duracaoAtual}|${disponibilidadeRefreshKey}`;

  const horariosGradeDia = useMemo(() => {
    if (!dataSelecionada || !duracaoAtual || !configuracaoHorariosCarregada) {
      return [];
    }
    return gerarHorariosDisponiveis({
      data: dataSelecionada,
      duracaoMinutos: duracaoAtual,
      intervaloMinutos: configuracaoHorarios.intervaloPadraoMinutos,
      configuracaoHorarios,
    }).map((slot) => slot.horaInicio);
  }, [dataSelecionada, duracaoAtual, configuracaoHorarios, configuracaoHorariosCarregada]);

  useEffect(() => {
    let ativo = true;
    async function carregarHorarios() {
      if (!dataSelecionada || !servicoAtual) return;
      setErroDisponibilidade(null);
      try {
        const disponibilidade = await consultarHorariosDisponiveis({
          data: dataSelecionada,
          duracaoMinutos: duracaoAtual,
          servicoId: selectedServiceId,
        });
        if (ativo) {
          setHorariosBackendState({
            key: horariosQueryKey,
            slots: disponibilidade.horarios,
            motivosBloqueioDia: disponibilidade.motivosBloqueioDia,
          });
        }
      } catch (error) {
        if (ativo) {
          setHorariosBackendState({ key: horariosQueryKey, slots: [], motivosBloqueioDia: [] });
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
  const motivosBloqueioDia =
    horariosBackendState?.key === horariosQueryKey ? horariosBackendState.motivosBloqueioDia : [];
  const horariosCarregando = Boolean(
    dataSelecionada && servicoAtual && horariosBackendState?.key !== horariosQueryKey,
  );

  // Cálculos de valor
  const valoresSinal = servicoAtual
    ? calculateServiceSinal(servicoAtual)
    : { sinalInCents: 0, saldoInCents: 0 };
  const valorSinalReais = valoresSinal.sinalInCents / 100;
  const saldoRestanteReais = valoresSinal.saldoInCents / 100;
  const creditoSelecionado = creditosSinal.find((credito) => credito.id === creditoSelecionadoId);
  const saldoCreditoSelecionado = Number(
    creditoSelecionado?.creditoRestanteEmCentavos ?? creditoSelecionado?.valorSinalEmCentavos ?? 0,
  );
  const creditoAplicadoEmCentavos = creditoSelecionado
    ? Math.min(valoresSinal.sinalInCents, Math.max(0, saldoCreditoSelecionado))
    : 0;
  const valorPendenteSinalEmCentavos = valoresSinal.sinalInCents - creditoAplicadoEmCentavos;
  const creditoCobreSinal = Boolean(creditoSelecionado && valorPendenteSinalEmCentavos === 0);
  const escolhaCreditoDifereDoPix = Boolean(
    agendamentoAguardandoPix &&
    pixPayment?.qrCode &&
    (agendamentoAguardandoPix.creditoAgendamentoOrigemId || null) !==
      (creditoSelecionadoId || null),
  );
  const dataFormatadaTexto = new Date(`${dataSelecionada}T12:00:00`).toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: '2-digit',
    month: 'short',
  });

  const currentUserId = currentUser?.uid;
  const concluirAgendamentoPix = useCallback(
    (creditoRestanteEmCentavos = 0) => {
      if (currentUserId) clearPendingPixBooking(sessionStorage, currentUserId);
      setCreditoRestanteFinalEmCentavos(creditoRestanteEmCentavos);
      setStep('concluido');
    },
    [currentUserId],
  );

  useEffect(() => {
    let ativo = true;
    void Promise.resolve().then(async () => {
      if (!currentUserId) {
        if (ativo) setCreditosSinal([]);
        return;
      }
      try {
        const creditos = await listarCreditosSinalDisponiveis(currentUserId);
        if (ativo) setCreditosSinal(creditos);
      } catch {
        if (ativo) setCreditosSinal([]);
      }
    });
    return () => {
      ativo = false;
    };
  }, [currentUserId]);

  useEffect(() => {
    const uid = currentUserId;
    if (!uid) return;
    const booking = readPendingPixBooking(sessionStorage, uid);
    if (!booking) return;
    // Uma reserva Pix só pode ser retomada no fluxo do serviço que a criou.
    // O registro permanece salvo até expirar, mas não deve sequestrar outro agendamento.
    if (selectedServiceId && booking.servicoId !== selectedServiceId) {
      // A escolha de outro serviço abandona a retomada automática da reserva antiga.
      clearPendingPixBooking(sessionStorage, uid);
      return;
    }
    let ativo = true;
    void Promise.resolve()
      .then(() => {
        if (!ativo) return;
        setAgendamentoAguardandoPix(booking);
        setCreditoSelecionadoId(booking.creditoAgendamentoOrigemId ?? '');
        setStep('pagamento');
        return consultarPixMercadoPago(booking.id);
      })
      .then((result) => {
        if (!ativo || !result?.sucesso || !result.dados) return;
        if (result.dados.status === 'expirado') {
          clearPendingPixBooking(sessionStorage, uid);
          setAgendamentoAguardandoPix(null);
          setPixPayment(null);
          setErroPagamento(
            'O prazo de 30 minutos para o Pix terminou. Escolha novamente um horário.',
          );
          setStep('calendario');
          return;
        }
        setPixPayment(result.dados);
        if (result.dados.status === 'pago')
          concluirAgendamentoPix(result.dados.creditoRestanteEmCentavos);
      });
    return () => {
      ativo = false;
    };
  }, [currentUserId, selectedServiceId, concluirAgendamentoPix]);

  useEffect(() => {
    const bookingId = agendamentoAguardandoPix?.id;
    // Só consultar periodicamente depois de existir uma cobrança retornada pela API.
    // Uma reserva retomada sem pagamento ainda não tem documento e o GET responde 404.
    if (!bookingId || step !== 'pagamento' || !pixPayment || pixPayment.status === 'pago') return;
    let ativo = true;
    const timer = window.setInterval(() => {
      void consultarPixMercadoPago(bookingId).then((result) => {
        if (!ativo || !result.sucesso || !result.dados) return;
        setPixPayment(result.dados);
        if (result.dados.status === 'pago')
          concluirAgendamentoPix(result.dados.creditoRestanteEmCentavos);
        if (result.dados.status === 'expirado') {
          if (currentUser?.uid) clearPendingPixBooking(sessionStorage, currentUser.uid);
          setAgendamentoAguardandoPix(null);
          setPixPayment(null);
          setErroPagamento(
            'O prazo de 30 minutos para o Pix terminou. Escolha novamente um horário.',
          );
          setStep('calendario');
        }
      });
    }, 5000);
    return () => {
      ativo = false;
      window.clearInterval(timer);
    };
  }, [agendamentoAguardandoPix?.id, currentUser?.uid, pixPayment, step, concluirAgendamentoPix]);

  const handleFinalizarPix = async () => {
    if (criandoPagamento) return;
    setErroPagamento(null);
    const service = servicoAtual;
    if (!service) {
      setErroPagamento(
        'O serviço selecionado não está mais disponível. Atualize a página e tente novamente.',
      );
      return;
    }
    if (servicoAtual.exigeLiberacaoMedica && avaliacaoContraindicacao?.bloqueado) {
      setErroPagamento(
        'Este atendimento exige liberação médica prévia antes de confirmar a reserva.',
      );
      return;
    }
    if (!currentUser) {
      setErroPagamento('Entre na sua conta para continuar com o agendamento.');
      return;
    }
    if (!(await verificarCpfPerfilParaPix())) {
      setErroPagamento('Adicione um CPF válido ao seu perfil antes de gerar o Pix.');
      return;
    }
    if (escolhaCreditoDifereDoPix) setPixPayment(null);
    setCriandoPagamento(true);
    try {
      let booking = agendamentoAguardandoPix;
      if (!booking) {
        const bookingResult = await solicitarAgendamentoBackend({
          servicoId: service.id,
          servicoNome: service.name,
          duracaoMinutos: service.durationMinutes,
          valorTotalEmCentavos: service.priceInCents,
          dataHoraInicio: new Date(`${dataSelecionada}T${horarioSelecionado}:00`).toISOString(),
          metodoPagamento: 'pix',
          ...(creditoSelecionadoId ? { creditoAgendamentoId: creditoSelecionadoId } : {}),
          profissionalId: 'prof-tais-romagnoli',
          profissionalNome: 'Tais Romagnoli',
          tempoReservaMinutos: TEMPO_RESERVA_PIX_MINUTOS,
        });
        if (!bookingResult.sucesso || !bookingResult.dados) {
          setErroPagamento(bookingResult.erro || 'Não foi possível reservar este horário.');
          setDisponibilidadeRefreshKey((k) => k + 1);
          return;
        }
        booking = mapBackendAgendamentoToUi(bookingResult.dados);
        setAgendamentoAguardandoPix(booking);
        savePendingPixBooking(sessionStorage, currentUser.uid, booking);
      }
      const paymentResult = await solicitarPixMercadoPago(booking.id, creditoSelecionadoId || null);
      if (!paymentResult.sucesso || !paymentResult.dados) {
        setErroPagamento(paymentResult.erro || 'Não foi possível gerar o Pix.');
        return;
      }
      if (creditoCobreSinal && paymentResult.dados.status !== 'pago') {
        setErroPagamento(
          'A API não confirmou a quitação integral do sinal com o crédito. O agendamento ainda não foi confirmado; revise o crédito antes de tentar novamente.',
        );
        return;
      }
      const bookingComCredito = {
        ...booking,
        creditoAgendamentoOrigemId: creditoSelecionadoId || undefined,
      };
      setAgendamentoAguardandoPix(bookingComCredito);
      savePendingPixBooking(sessionStorage, currentUser.uid, bookingComCredito);
      setPixPayment(paymentResult.dados);
      if (paymentResult.dados.status === 'pago')
        concluirAgendamentoPix(paymentResult.dados.creditoRestanteEmCentavos);
    } finally {
      setCriandoPagamento(false);
    }
  };

  const voltarParaServicos = () => {
    if (currentUserId && agendamentoAguardandoPix) {
      const pixAindaAtivo =
        Boolean(pixPayment?.qrCode) &&
        !['pago', 'cancelado', 'recusado', 'expirado'].includes(pixPayment?.status ?? '');
      const mensagem = pixAindaAtivo
        ? 'A reserva anterior continuará ativa por até 30 minutos. O Pix atual também continuará válido; se você pagá-lo, confirmará o horário original. Deseja escolher outro horário?'
        : 'A reserva anterior continuará ativa por até 30 minutos antes de liberar o horário. Deseja escolher outro horário?';

      if (!window.confirm(mensagem)) return;
      // Keep the server reservation and its Pix active, but stop auto-restoring
      // this screen after the client chooses to start another appointment.
      clearPendingPixBooking(sessionStorage, currentUserId);
    }
    navigate('/servicos');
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
    const mostrarAlertaAnamnese = !currentUser || anamneseCompleta === false;
    return (
      <>
        {mostrarAlertaAnamnese ? (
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
          horariosGradeDia={horariosGradeDia}
          motivosBloqueioDia={motivosBloqueioDia}
          horariosCarregando={horariosCarregando}
          diasAtivosClinica={configuracaoHorarios.dias
            .filter((dia) => dia.ativo && dia.turnos.length > 0)
            .map((dia) => dia.dia)}
          onSelectData={(isoDate) => setDataSelecionada(isoDate)}
          onSelectHorario={(hora) => setHorarioSelecionado(hora)}
          onConfirmar={() => {
            if (!currentUser || anamneseCompleta !== true) {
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

  if (step === 'concluido') {
    return (
      <AppShell activeTab="inicio" title="Agendamento confirmado">
        <main
          data-testid="pagina-confirmacao-concluido"
          className="mx-auto max-w-2xl space-y-4 rounded-3xl bg-white p-6 text-center shadow-sm"
        >
          <h1 className="text-2xl font-bold text-[var(--color-success-text)]">
            Pagamento confirmado
          </h1>
          <p>Seu sinal foi recebido e o agendamento está confirmado.</p>
          {creditoRestanteFinalEmCentavos > 0 && (
            <p role="status" data-testid="credito-restante-apos-agendamento">
              Crédito restante de {formatServicePrice(creditoRestanteFinalEmCentavos)} salvo para um
              próximo sinal.
            </p>
          )}
          <Link
            className="font-semibold text-[var(--color-brand-deep)] underline"
            to="/agendamentos"
          >
            Ver meus agendamentos
          </Link>
        </main>
      </AppShell>
    );
  }

  if (step === 'pagamento') {
    const pixRequerNovoCodigo = ['recusado', 'cancelado'].includes(pixPayment?.status ?? '');
    const pixAguardandoPagamento = Boolean(
      pixPayment?.qrCode &&
      !['recusado', 'cancelado', 'expirado', 'pago'].includes(pixPayment.status),
    );
    return (
      <div className="min-h-dvh bg-[var(--color-canvas-neutral)] pb-16 text-[var(--color-text-primary)]">
        <header className="sticky top-0 z-30 bg-gradient-to-b from-[#8F75D0] to-[#7A60B8] py-4 text-white shadow-md">
          <div className="mx-auto flex max-w-4xl items-center justify-between px-4 sm:px-6">
            <button
              type="button"
              data-testid="voltar-confirmacao-btn"
              onClick={() => setStep('confirmacao')}
              aria-label="Voltar para confirmação"
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20 text-white"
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
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Pagamento do sinal</h1>
            <div className="w-10" />
          </div>
        </header>

        <main className="mx-auto mt-6 max-w-3xl space-y-5 px-4 sm:px-6">
          <section className="rounded-3xl border border-[var(--color-border-default)] bg-white p-5 shadow-sm sm:p-6">
            <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--color-brand-deep)]">
              Valor do sinal
            </h2>
            <div className="mt-3 flex items-center justify-between rounded-2xl bg-[var(--color-brand-soft)] px-4 py-4">
              <span className="text-sm font-semibold text-[var(--color-brand-deep)]">
                {servicoAtual.name}
              </span>
              <span
                data-testid="valor-sinal-display"
                className="text-lg font-bold text-[var(--color-brand-deep)]"
              >
                {formatServicePrice(valoresSinal.sinalInCents)}
              </span>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-[var(--color-text-secondary)]">
              O valor definitivo será calculado pela API com base no serviço cadastrado.
            </p>
          </section>

          {agendamentoAguardandoPix && pixPayment?.qrCode && (
            <>
              {Boolean(pixPayment.valorCreditoAplicadoEmCentavos) && (
                <p
                  role="status"
                  data-testid="credito-aplicado-no-sinal"
                  className="rounded-xl bg-emerald-50 p-3 text-center text-sm text-emerald-900"
                >
                  Crédito de {formatServicePrice(pixPayment.valorCreditoAplicadoEmCentavos ?? 0)}{' '}
                  aplicado ao sinal. Valor restante para pagar agora:{' '}
                  {formatServicePrice(pixPayment.valorEmCentavos)}.
                </p>
              )}
              <PixQrCode
                valorFormatado={formatServicePrice(pixPayment.valorEmCentavos)}
                pixPayload={pixPayment.qrCode}
                pagamentoExpiraEm={pixPayment.expiraEm}
              />
            </>
          )}
          {erroPagamento && (
            <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">
              {erroPagamento}{' '}
              {erroPagamento.toLowerCase().includes('cpf') && (
                <Link
                  className="font-semibold underline"
                  to="/perfil"
                  target="_blank"
                  rel="noreferrer"
                >
                  Abrir perfil
                </Link>
              )}
            </p>
          )}
          {pixPayment && (
            <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800">
              {pixPayment.status === 'recusado'
                ? 'O Mercado Pago recusou o pagamento. Gere um novo código Pix ou tente novamente.'
                : pixPayment.status === 'cancelado'
                  ? 'Esta cobrança foi cancelada. Gere um novo código Pix para continuar.'
                  : 'Aguardando confirmação do Mercado Pago. Esta tela consulta o status automaticamente.'}
            </p>
          )}
          <button
            type="button"
            data-testid="finalizar-agendamento-btn"
            disabled={criandoPagamento || pixAguardandoPagamento}
            onClick={() => void handleFinalizarPix()}
            className="inline-flex min-h-12 w-full items-center justify-center rounded-2xl bg-[var(--color-brand-strong)] px-6 py-3.5 text-sm font-bold text-white shadow-md disabled:cursor-wait disabled:opacity-70"
          >
            {criandoPagamento
              ? 'Gerando Pix…'
              : pixAguardandoPagamento
                ? 'Pix gerado'
                : pixRequerNovoCodigo
                  ? 'Gerar novo Pix'
                  : 'Gerar Pix e continuar'}
          </button>
          <button
            type="button"
            data-testid="voltar-servicos-pagamento-btn"
            onClick={voltarParaServicos}
            className="inline-flex min-h-12 w-full items-center justify-center rounded-2xl border border-[#DDD6FE] bg-[var(--color-brand-soft)] px-6 py-3.5 text-sm font-bold text-[var(--color-brand-deep)]"
          >
            Voltar para serviços
          </button>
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
        {servicoAtual.exigeLiberacaoMedica && avaliacaoContraindicacao?.bloqueado && (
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
            {creditosSinal.length > 0 && (
              <section
                aria-labelledby="credito-sinal-title"
                className="rounded-3xl border border-emerald-200 bg-emerald-50 p-5 shadow-sm sm:p-6"
              >
                <h2 id="credito-sinal-title" className="text-sm font-bold text-emerald-900">
                  Crédito de sinal disponível
                </h2>
                <p className="mt-1 text-xs text-emerald-800">
                  Escolha um crédito para abater no sinal. Se sobrar saldo, ele continuará
                  disponível.
                </p>
                <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-2xl border border-emerald-200 bg-white p-3 text-sm">
                  <input
                    type="radio"
                    name="credito-sinal"
                    data-testid="usar-credito-sinal"
                    checked={Boolean(creditoSelecionadoId)}
                    onChange={() => setCreditoSelecionadoId(creditosSinal[0]?.id ?? '')}
                    className="mt-1 accent-emerald-700"
                  />
                  <span>
                    <span className="block font-semibold text-[var(--color-text-primary)]">
                      Usar crédito de{' '}
                      {formatServicePrice(
                        creditosSinal[0]?.creditoRestanteEmCentavos ??
                          creditosSinal[0]?.valorSinalEmCentavos ??
                          0,
                      )}
                    </span>
                    <span className="mt-0.5 block text-xs text-[var(--color-text-secondary)]">
                      O desconto será aplicado ao sinal; eventual diferença será cobrada via Pix.
                    </span>
                  </span>
                </label>
                {creditoSelecionadoId && (
                  <button
                    type="button"
                    className="mt-2 text-xs font-semibold text-emerald-800 underline"
                    onClick={() => setCreditoSelecionadoId('')}
                  >
                    Não usar neste agendamento
                  </button>
                )}
              </section>
            )}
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
                      Sinal de reserva (30%)
                    </p>
                    <p className="text-[11px] text-[var(--color-text-secondary)]">
                      Pago agora para confirmação
                    </p>
                  </div>
                  <span className="text-base font-bold text-[var(--color-brand-deep)]">
                    {formatServicePrice(valorSinalReais * 100)}
                  </span>
                </div>

                {creditoAplicadoEmCentavos > 0 && (
                  <div
                    data-testid="resumo-credito-sinal"
                    className="flex items-center justify-between text-sm text-emerald-800"
                  >
                    <span>Crédito aplicado ao sinal:</span>
                    <span className="font-bold">
                      − {formatServicePrice(creditoAplicadoEmCentavos)}
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-between rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">
                  <span>
                    {creditoCobreSinal ? 'Sinal coberto pelo crédito:' : 'Valor a pagar agora:'}
                  </span>
                  <span data-testid="valor-sinal-apos-credito" className="font-bold">
                    {formatServicePrice(valorPendenteSinalEmCentavos)}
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
              {erroPagamento && (
                <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">
                  {erroPagamento}{' '}
                  {erroPagamento.toLowerCase().includes('cpf') && (
                    <Link
                      className="font-semibold underline"
                      to="/perfil"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Abrir perfil
                    </Link>
                  )}
                </p>
              )}
              <button
                type="button"
                data-testid="avancar-pagamento-btn"
                disabled={criandoPagamento}
                onClick={() => {
                  if (!currentUser) {
                    navigate('/login', { replace: true });
                    return;
                  }
                  if (creditoCobreSinal || escolhaCreditoDifereDoPix) {
                    void handleFinalizarPix();
                    return;
                  }
                  setStep('pagamento');
                }}
                className="inline-flex min-h-12 w-full items-center justify-center rounded-2xl bg-[var(--color-brand-strong)] px-6 py-3.5 text-sm font-bold text-white shadow-md transition-all hover:bg-[var(--color-brand-deep)] active:scale-[0.98]"
              >
                {criandoPagamento
                  ? 'Processando pagamento…'
                  : creditoCobreSinal
                    ? 'Confirmar agendamento com crédito'
                    : 'Avançar para Pagamento'}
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
