import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { updateProfile, verifyBeforeUpdateEmail } from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { z } from 'zod';
import { AppShell } from '@/components/ui/AppShell';
import { useOptionalAuth } from '@/features/auth/auth-context';
import { getUserDisplayName, getUserInitials } from '@/features/auth/user-display';
import { LogoutButton } from '@/features/auth/components/LogoutButton';
import { auth, db } from '@/lib/firebase';
import { normalizarCpf, validarCpf, type ContactPreferences } from '@clinica/shared';
import {
  consultarRecorrenciaCliente,
  type ClientRecorrenciaData,
} from '@/services/cliente-perfil-service';

const profileSchema = z.object({
  nome: z
    .string()
    .min(1, 'O nome é obrigatório')
    .min(3, 'O nome deve ter pelo menos 3 caracteres')
    .regex(/^[A-Za-zÀ-ÖØ-öø-ÿ\s]+$/, 'O nome deve conter apenas letras'),
  telefone: z
    .string()
    .min(1, 'O telefone é obrigatório')
    .regex(/^\(\d{2}\)\d{5}-\d{4}$/, 'Formato de telefone inválido. Use (XX)XXXXX-XXXX'),
  cep: z
    .string()
    .refine((value) => value === '' || /^\d{5}-?\d{3}$/.test(value), 'Informe um CEP válido.'),
  email: z.string().trim().email('Informe um e-mail válido.'),
  cpf: z.string().superRefine((cpf, context) => {
    if (cpf && !validarCpf(cpf)) {
      context.addIssue({ code: 'custom', message: 'Informe um CPF válido.' });
    }
  }),
});

type ProfileErrors = Partial<Record<'nome' | 'telefone' | 'cep' | 'email' | 'cpf', string>>;

function formatTelefone(value: string): string {
  const cleaned = value.replace(/\D/g, '').slice(0, 11);
  if (cleaned.length <= 2) return cleaned ? `(${cleaned}` : '';
  if (cleaned.length <= 7) return `(${cleaned.slice(0, 2)})${cleaned.slice(2)}`;
  return `(${cleaned.slice(0, 2)})${cleaned.slice(2, 7)}-${cleaned.slice(7)}`;
}

function formatCep(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 8);
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
}

function formatCpf(value: string): string {
  const digits = normalizarCpf(value);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

const defaultPreferences: ContactPreferences = {
  whatsapp: true,
  email: true,
  lembretesAgendamento: true,
};

export function ClientProfilePage() {
  const authContext = useOptionalAuth();
  const navigate = useNavigate();

  const currentUser = authContext?.currentUser ?? null;
  const isAuthReady = authContext?.isAuthReady ?? true;

  const [nome, setNome] = useState('');
  const [telefone, setTelefone] = useState('');
  const [cep, setCep] = useState('');
  const [cpf, setCpf] = useState('');
  const [email, setEmail] = useState(currentUser?.email || '');
  const [preferencias, setPreferencias] = useState<ContactPreferences>(defaultPreferences);
  const [recorrencia, setRecorrencia] = useState<ClientRecorrenciaData | null>(null);
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [loadingDoc, setLoadingDoc] = useState(true);
  const [saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isAuthReady) return;

    if (!currentUser) {
      navigate('/login', { replace: true });
      return;
    }

    let isMounted = true;

    async function loadClientData() {
      setLoadingDoc(true);
      const fallbackName = currentUser?.displayName || '';
      setNome(fallbackName);

      if (!db || !currentUser) {
        setLoadingDoc(false);
        return;
      }

      try {
        const clientDocRef = doc(db, 'clientes', currentUser.uid);
        const snapshot = await getDoc(clientDocRef);

        if (isMounted && snapshot.exists()) {
          const data = snapshot.data();
          if (data.nome) setNome(data.nome);
          if (data.telefone) setTelefone(formatTelefone(data.telefone));
          if (typeof data.cpf === 'string') setCpf(formatCpf(data.cpf));
          setCep(formatCep(typeof data.cep === 'string' ? data.cep : ''));
          setEmail(currentUser?.email || (typeof data.email === 'string' ? data.email : ''));

          // After Firebase Auth confirms an email change, sync its verified address to the client record.
          if (currentUser?.email && currentUser.emailVerified && data.email !== currentUser.email) {
            await setDoc(
              clientDocRef,
              { email: currentUser.email, updatedAt: new Date().toISOString() },
              { merge: true },
            );
          }
          if (data.preferenciasContato) {
            setPreferencias({
              whatsapp: data.preferenciasContato.whatsapp ?? true,
              email: data.preferenciasContato.email ?? true,
              lembretesAgendamento: data.preferenciasContato.lembretesAgendamento ?? true,
            });
          }

          if (
            typeof data.totalAtendimentosMes === 'number' ||
            typeof data.recorrente === 'boolean'
          ) {
            const isRecorrente = Boolean(
              data.recorrente ||
              (typeof data.totalAtendimentosMes === 'number' && data.totalAtendimentosMes >= 2),
            );
            setRecorrencia({
              recorrente: isRecorrente,
              totalAtendimentosMes:
                typeof data.totalAtendimentosMes === 'number' ? data.totalAtendimentosMes : 0,
              totalAtendimentosConcluidos:
                typeof data.totalAtendimentosConcluidos === 'number'
                  ? data.totalAtendimentosConcluidos
                  : undefined,
              mesReferencia: data.mesReferenciaRecorrencia,
              ultimoAtendimento: data.ultimoAtendimento,
            });
          }
        }

        // Tenta sincronizar a recorrência mais recente via backend
        void consultarRecorrenciaCliente(currentUser.uid).then((rec) => {
          if (isMounted && rec) {
            setRecorrencia(rec);
          }
        });
      } catch {
        // Usa dados de fallback
      } finally {
        if (isMounted) {
          setLoadingDoc(false);
        }
      }
    }

    void loadClientData();

    return () => {
      isMounted = false;
    };
  }, [currentUser, isAuthReady, navigate]);

  const handleTelefoneChange = (e: ChangeEvent<HTMLInputElement>) => {
    const formatted = formatTelefone(e.target.value);
    setTelefone(formatted);
    if (errors.telefone) {
      setErrors((curr) => ({ ...curr, telefone: undefined }));
    }
  };

  const handleCpfChange = (e: ChangeEvent<HTMLInputElement>) => {
    setCpf(formatCpf(e.target.value));
    if (errors.cpf) setErrors((current) => ({ ...current, cpf: undefined }));
  };

  const handleNomeChange = (e: ChangeEvent<HTMLInputElement>) => {
    setNome(e.target.value);
    if (errors.nome) {
      setErrors((curr) => ({ ...curr, nome: undefined }));
    }
  };

  const handleCepChange = (e: ChangeEvent<HTMLInputElement>) => {
    const formatted = formatCep(e.target.value);
    setCep(formatted);
    if (errors.cep) setErrors((curr) => ({ ...curr, cep: undefined }));
  };

  const handlePreferenceToggle = (key: keyof ContactPreferences) => {
    setPreferencias((curr) => ({ ...curr, [key]: !curr[key] }));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSuccessMessage(null);
    setErrorMessage(null);

    const result = profileSchema.safeParse({ nome, telefone, cep, email, cpf: normalizarCpf(cpf) });
    if (!result.success) {
      const fieldErrors: ProfileErrors = {};
      result.error.issues.forEach((issue) => {
        const path = issue.path[0] as keyof ProfileErrors;
        fieldErrors[path] = issue.message;
      });
      setErrors(fieldErrors);
      return;
    }

    setErrors({});
    if (!currentUser) {
      setErrorMessage('Sessão expirada. Faça login novamente.');
      return;
    }

    setSaving(true);
    try {
      const cleanNome = nome.trim();
      const cleanTelefone = telefone.trim();
      const cleanCep = cep.trim();
      const cleanCpf = normalizarCpf(cpf);
      const cleanEmail = email.trim().toLowerCase();
      const emailMudou = cleanEmail !== (currentUser.email || '').trim().toLowerCase();

      // Atualiza o perfil no Firebase Auth
      if (auth?.currentUser) {
        await updateProfile(auth.currentUser, { displayName: cleanNome });
        if (emailMudou) {
          await verifyBeforeUpdateEmail(auth.currentUser, cleanEmail);
        }
      } else if (emailMudou) {
        throw new Error('Faça login novamente para solicitar a troca do e-mail.');
      }

      // Atualiza o cadastro do cliente no Firestore
      if (db) {
        const clientDocRef = doc(db, 'clientes', currentUser.uid);
        await setDoc(
          clientDocRef,
          {
            nome: cleanNome,
            telefone: cleanTelefone,
            cep: cleanCep,
            cpf: cleanCpf,
            preferenciasContato: preferencias,
            updatedAt: new Date().toISOString(),
          },
          { merge: true },
        );
      }

      setSuccessMessage(
        emailMudou
          ? 'Dados salvos. Confirme a troca pelo link enviado ao novo e-mail; o endereço de login muda após a confirmação.'
          : 'Perfil e preferências atualizados com sucesso!',
      );
    } catch (error) {
      const code = (error as { code?: string }).code;
      setErrorMessage(
        code === 'auth/requires-recent-login'
          ? 'Para trocar o e-mail, saia e entre novamente e tente de novo.'
          : code === 'auth/email-already-in-use'
            ? 'Este e-mail já está sendo usado por outra conta.'
            : error instanceof Error && error.message.includes('Faça login novamente')
              ? error.message
              : 'Não foi possível salvar as alterações. Tente novamente mais tarde.',
      );
    } finally {
      setSaving(false);
    }
  };

  const displayName = getUserDisplayName(currentUser);
  const initials = getUserInitials(displayName);

  return (
    <AppShell
      activeTab="perfil"
      eyebrow="Tais Romagnoli — Massoterapia"
      title="Meu Perfil"
      description="Consulte seus dados cadastrais e personalize como a clínica se comunica com você."
    >
      <div className="mx-auto max-w-2xl">
        {loadingDoc ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="h-10 w-10 animate-spin rounded-full border-4 border-[var(--color-brand-primary)] border-t-transparent" />
            <p className="mt-4 text-sm font-medium text-[var(--color-text-secondary)]">
              Carregando dados do perfil…
            </p>
          </div>
        ) : (
          <>
            <form onSubmit={handleSubmit} noValidate className="space-y-6">
              {successMessage && (
                <div
                  role="status"
                  className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-medium text-emerald-800"
                >
                  <svg
                    className="h-5 w-5 shrink-0 text-emerald-600"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M5 13l4 4L19 7"
                    />
                  </svg>
                  <span>{successMessage}</span>
                </div>
              )}

              {errorMessage && (
                <div
                  role="alert"
                  className="flex items-center gap-3 rounded-xl border border-[var(--color-error-border)] bg-[var(--color-error-bg)] p-4 text-sm font-medium text-[var(--color-error-text)]"
                >
                  <svg
                    className="h-5 w-5 shrink-0 text-[var(--color-error-text)]"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                    />
                  </svg>
                  <span>{errorMessage}</span>
                </div>
              )}

              {/* Card de Identificação */}
              <section className="rounded-2xl border border-[var(--color-border-default)] bg-white p-6 shadow-[var(--shadow-card)] sm:p-7">
                <div className="flex items-center gap-4">
                  <div
                    aria-hidden="true"
                    className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-[var(--color-brand-soft)] text-xl font-bold text-[var(--color-brand-deep)]"
                  >
                    {initials}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-lg font-bold text-[var(--color-text-primary)]">
                      {displayName}
                    </h2>
                    <p className="truncate text-sm text-[var(--color-text-secondary)]">
                      {currentUser?.email}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                        Conta Ativa
                      </span>
                      {recorrencia?.recorrente && (
                        <span
                          data-testid="badge-cliente-recorrente"
                          className="inline-flex items-center gap-1.5 rounded-full border border-amber-200/90 bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-900 shadow-sm"
                        >
                          <svg
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-amber-600"
                            fill="currentColor"
                            viewBox="0 0 20 20"
                          >
                            <path
                              fillRule="evenodd"
                              d="M10.868 2.884c-.321-.772-1.415-.772-1.736 0l-1.83 4.401-4.753.381c-.833.067-1.171 1.107-.536 1.651l3.62 3.102-1.106 4.637c-.194.813.691 1.456 1.405 1.02L10 15.591l4.069 2.485c.713.436 1.598-.207 1.404-1.02l-1.106-4.637 3.62-3.102c.635-.544.297-1.584-.536-1.65l-4.752-.382-1.831-4.401z"
                              clipRule="evenodd"
                            />
                          </svg>
                          Cliente Recorrente
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </section>

              {/* Card de Destaque de Recorrência Mensal */}
              {recorrencia?.recorrente && (
                <section
                  data-testid="secao-cliente-recorrente"
                  className="rounded-2xl border border-amber-200/90 bg-gradient-to-br from-amber-50/70 via-white to-amber-50/40 p-6 shadow-[var(--shadow-card)] sm:p-7"
                >
                  <div className="flex items-start gap-4">
                    <div
                      aria-hidden="true"
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-100 text-amber-800"
                    >
                      <svg
                        className="h-6 w-6 text-amber-700"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M16.5 18.75h-9m9 0a3 3 0 013 3h-15a3 3 0 013-3m9 0v-3.375c0-.621-.504-1.125-1.125-1.125h-.871M7.5 18.75v-3.375c0-.621.504-1.125 1.125-1.125h.872m5.004 0V9.75a3 3 0 00-3-3m0 0a3 3 0 00-3 3v4.5m6 0H9"
                        />
                      </svg>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-bold text-amber-950">Cliente Recorrente</h2>
                        <span className="rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                          {recorrencia.totalAtendimentosMes}{' '}
                          {recorrencia.totalAtendimentosMes === 1
                            ? 'sessão concluída'
                            : 'sessões concluídas'}{' '}
                          no mês
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
                        Você atingiu o critério de recorrência mensal da clínica ao concluir pelo
                        menos duas sessões neste mês.
                      </p>
                    </div>
                  </div>
                </section>
              )}

              {/* Card de Dados Pessoais */}
              <section className="rounded-2xl border border-[var(--color-border-default)] bg-white p-6 shadow-[var(--shadow-card)] sm:p-7">
                <h2 className="text-base font-bold text-[var(--color-text-primary)]">
                  Dados Pessoais
                </h2>
                <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                  Mantenha suas informações corretas para identificação nos atendimentos.
                </p>

                <div className="mt-5 space-y-4">
                  {/* Nome Completo */}
                  <div>
                    <label
                      htmlFor="profile-nome"
                      className="mb-1.5 block text-sm font-medium text-[var(--color-text-secondary)]"
                    >
                      Nome Completo
                    </label>
                    <input
                      id="profile-nome"
                      type="text"
                      disabled={saving}
                      value={nome}
                      onChange={handleNomeChange}
                      placeholder="Seu nome completo"
                      aria-invalid={Boolean(errors.nome)}
                      aria-describedby={errors.nome ? 'nome-error' : undefined}
                      className={`min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-[var(--color-text-primary)] transition-colors placeholder:text-[var(--color-icon-muted)] disabled:bg-[var(--color-canvas-neutral)] ${
                        errors.nome
                          ? 'border-[var(--color-error-border)]'
                          : 'border-[var(--color-border-default)] hover:border-[var(--color-brand-primary)]'
                      }`}
                    />
                    {errors.nome && (
                      <p
                        id="nome-error"
                        role="alert"
                        className="mt-1.5 text-xs font-medium text-[var(--color-error-text)]"
                      >
                        {errors.nome}
                      </p>
                    )}
                  </div>

                  {/* Telefone / WhatsApp */}
                  <div>
                    <label
                      htmlFor="profile-telefone"
                      className="mb-1.5 block text-sm font-medium text-[var(--color-text-secondary)]"
                    >
                      Telefone / WhatsApp
                    </label>
                    <input
                      id="profile-telefone"
                      type="tel"
                      disabled={saving}
                      value={telefone}
                      onChange={handleTelefoneChange}
                      placeholder="(11)99999-9999"
                      aria-invalid={Boolean(errors.telefone)}
                      aria-describedby={errors.telefone ? 'telefone-error' : undefined}
                      className={`min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-[var(--color-text-primary)] transition-colors placeholder:text-[var(--color-icon-muted)] disabled:bg-[var(--color-canvas-neutral)] ${
                        errors.telefone
                          ? 'border-[var(--color-error-border)]'
                          : 'border-[var(--color-border-default)] hover:border-[var(--color-brand-primary)]'
                      }`}
                    />
                    {errors.telefone && (
                      <p
                        id="telefone-error"
                        role="alert"
                        className="mt-1.5 text-xs font-medium text-[var(--color-error-text)]"
                      >
                        {errors.telefone}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="profile-cpf"
                      className="mb-1.5 block text-sm font-medium text-[var(--color-text-secondary)]"
                    >
                      CPF
                    </label>
                    <input
                      id="profile-cpf"
                      name="cpf"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={14}
                      disabled={saving}
                      value={cpf}
                      onChange={handleCpfChange}
                      placeholder="000.000.000-00"
                      aria-invalid={Boolean(errors.cpf)}
                      aria-describedby={errors.cpf ? 'cpf-error' : 'cpf-help'}
                      className={`min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-[var(--color-text-primary)] transition-colors placeholder:text-[var(--color-icon-muted)] disabled:bg-[var(--color-canvas-neutral)] ${
                        errors.cpf
                          ? 'border-[var(--color-error-border)]'
                          : 'border-[var(--color-border-default)] hover:border-[var(--color-brand-primary)]'
                      }`}
                    />
                    {errors.cpf ? (
                      <p
                        id="cpf-error"
                        role="alert"
                        className="mt-1.5 text-xs font-medium text-[var(--color-error-text)]"
                      >
                        {errors.cpf}
                      </p>
                    ) : (
                      <p
                        id="cpf-help"
                        className="mt-1.5 text-xs text-[var(--color-text-secondary)]"
                      >
                        Necessário para identificar o pagador ao gerar seu Pix.
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="profile-cep"
                      className="mb-1.5 block text-sm font-medium text-[var(--color-text-secondary)]"
                    >
                      CEP
                    </label>
                    <input
                      id="profile-cep"
                      type="text"
                      inputMode="numeric"
                      autoComplete="postal-code"
                      maxLength={9}
                      disabled={saving}
                      value={cep}
                      onChange={handleCepChange}
                      placeholder="00000-000"
                      aria-invalid={Boolean(errors.cep)}
                      aria-describedby={errors.cep ? 'cep-error' : undefined}
                      className={`min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-[var(--color-text-primary)] transition-colors placeholder:text-[var(--color-icon-muted)] disabled:bg-[var(--color-canvas-neutral)] ${
                        errors.cep
                          ? 'border-[var(--color-error-border)]'
                          : 'border-[var(--color-border-default)] hover:border-[var(--color-brand-primary)]'
                      }`}
                    />
                    {errors.cep && (
                      <p
                        id="cep-error"
                        role="alert"
                        className="mt-1.5 text-xs font-medium text-[var(--color-error-text)]"
                      >
                        {errors.cep}
                      </p>
                    )}
                  </div>

                  {/* E-mail de acesso */}
                  <div>
                    <label
                      htmlFor="profile-email"
                      className="mb-1.5 block text-sm font-medium text-[var(--color-text-secondary)]"
                    >
                      E-mail de Login
                    </label>
                    <input
                      id="profile-email"
                      type="email"
                      autoComplete="email"
                      disabled={saving}
                      value={email}
                      onChange={(event) => {
                        setEmail(event.target.value);
                        if (errors.email) setErrors((curr) => ({ ...curr, email: undefined }));
                      }}
                      aria-invalid={Boolean(errors.email)}
                      aria-describedby={errors.email ? 'email-error' : 'email-help'}
                      className={`min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-[var(--color-text-primary)] ${
                        errors.email
                          ? 'border-[var(--color-error-border)]'
                          : 'border-[var(--color-border-default)] hover:border-[var(--color-brand-primary)]'
                      }`}
                    />
                    {errors.email ? (
                      <p
                        id="email-error"
                        role="alert"
                        className="mt-1.5 text-xs font-medium text-[var(--color-error-text)]"
                      >
                        {errors.email}
                      </p>
                    ) : (
                      <p
                        id="email-help"
                        className="mt-1.5 text-xs text-[var(--color-text-secondary)]"
                      >
                        A troca do e-mail de login só será concluída após confirmar a mensagem
                        enviada ao novo endereço.
                      </p>
                    )}
                  </div>
                </div>
              </section>

              {/* Card de Preferências de Contato */}
              <section className="rounded-2xl border border-[var(--color-border-default)] bg-white p-6 shadow-[var(--shadow-card)] sm:p-7">
                <h2 className="text-base font-bold text-[var(--color-text-primary)]">
                  Preferências de Contato
                </h2>
                <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                  Escolha por quais canais você deseja receber comunicações e avisos da clínica.
                </p>

                <div className="mt-5 divide-y divide-[var(--color-border-default)]">
                  {/* WhatsApp */}
                  <div className="flex items-center justify-between py-3.5">
                    <div className="pr-4">
                      <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                        WhatsApp
                      </p>
                      <p className="text-xs text-[var(--color-text-secondary)]">
                        Receber confirmações de horários e contato direto da terapeuta.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={preferencias.whatsapp}
                      disabled={saving}
                      onClick={() => handlePreferenceToggle('whatsapp')}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-primary)] ${
                        preferencias.whatsapp ? 'bg-[var(--color-brand-strong)]' : 'bg-gray-200'
                      }`}
                    >
                      <span className="sr-only">Notificações por WhatsApp</span>
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          preferencias.whatsapp ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  {/* E-mail: mantido no código, oculto enquanto o canal não está disponível. */}
                  <div hidden className="hidden">
                    <div className="pr-4">
                      <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                        E-mail
                      </p>
                      <p className="text-xs text-[var(--color-text-secondary)]">
                        Receber comprovantes de reservas, novidades e recibos.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={preferencias.email}
                      disabled={saving}
                      onClick={() => handlePreferenceToggle('email')}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-primary)] ${
                        preferencias.email ? 'bg-[var(--color-brand-strong)]' : 'bg-gray-200'
                      }`}
                    >
                      <span className="sr-only">Notificações por E-mail</span>
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          preferencias.email ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Lembretes de agendamento */}
                  <div className="flex items-center justify-between py-3.5">
                    <div className="pr-4">
                      <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                        Lembretes de Sessão
                      </p>
                      <p className="text-xs text-[var(--color-text-secondary)]">
                        Avisos com antecedência para não esquecer de comparecer à sua massagem.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={preferencias.lembretesAgendamento}
                      disabled={saving}
                      onClick={() => handlePreferenceToggle('lembretesAgendamento')}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-primary)] ${
                        preferencias.lembretesAgendamento
                          ? 'bg-[var(--color-brand-strong)]'
                          : 'bg-gray-200'
                      }`}
                    >
                      <span className="sr-only">Lembretes de sessão</span>
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          preferencias.lembretesAgendamento ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              </section>

              {/* Card de Ficha de Anamnese */}
              <section className="rounded-2xl border border-[var(--color-border-default)] bg-white p-6 shadow-[var(--shadow-card)] sm:p-7">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="text-base font-bold text-[var(--color-text-primary)]">
                      Ficha de Anamnese e Avaliação
                    </h2>
                    <p className="mt-1 text-xs/5 text-[var(--color-text-secondary)]">
                      Informe seu histórico de saúde, queixas principais e preferências para que a
                      terapeuta personalize seus atendimentos com total segurança.
                    </p>
                  </div>
                  <Link
                    to="/anamnese"
                    className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl border border-[var(--color-brand-primary)] bg-[var(--color-brand-soft)] px-4 py-2.5 text-xs font-semibold text-[var(--color-brand-deep)] transition-colors hover:border-[var(--color-brand-deep)] hover:bg-[var(--color-brand-deep)] hover:text-white"
                  >
                    Preencher / Consultar Ficha
                  </Link>
                </div>
              </section>

              {/* Botão Salvar */}
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex min-h-12 w-full items-center justify-center rounded-xl bg-[var(--color-brand-strong)] px-6 py-3 text-sm font-semibold text-white shadow transition-colors hover:bg-[var(--color-brand-deep)] disabled:cursor-wait disabled:opacity-70 sm:w-auto"
                >
                  {saving ? 'Salvando alterações…' : 'Salvar alterações'}
                </button>
              </div>
            </form>

            {/* Atalhos da Conta e Saída */}
            <section className="mt-8 rounded-2xl border border-[var(--color-border-default)] bg-white p-6 shadow-[var(--shadow-card)] sm:p-7">
              <h2 className="text-base font-bold text-[var(--color-text-primary)]">
                Atalhos da Conta
              </h2>
              <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                Acesse rapidamente suas áreas exclusivas ou encerre sua sessão com segurança.
              </p>

              <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Link
                  to="/agendamentos"
                  className="flex items-center justify-between rounded-xl border border-[var(--color-border-default)] p-3.5 transition-colors hover:border-[var(--color-brand-primary)] hover:bg-[var(--color-brand-soft)]/40"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--color-brand-soft)] text-[var(--color-brand-deep)]">
                      <svg
                        className="h-5 w-5"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="1.8"
                          d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5"
                        />
                      </svg>
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                        Meus Agendamentos
                      </p>
                      <p className="text-xs text-[var(--color-text-secondary)]">
                        Histórico e próximos horários
                      </p>
                    </div>
                  </div>
                  <svg
                    className="h-4 w-4 text-[var(--color-icon-muted)]"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M9 5l7 7-7 7"
                    />
                  </svg>
                </Link>

                <Link
                  to="/notificacoes"
                  className="flex items-center justify-between rounded-xl border border-[var(--color-border-default)] p-3.5 transition-colors hover:border-[var(--color-brand-primary)] hover:bg-[var(--color-brand-soft)]/40"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--color-brand-soft)] text-[var(--color-brand-deep)]">
                      <svg
                        className="h-5 w-5"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="1.8"
                          d="M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0"
                        />
                      </svg>
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                        Notificações
                      </p>
                      <p className="text-xs text-[var(--color-text-secondary)]">
                        Comunicados e avisos da clínica
                      </p>
                    </div>
                  </div>
                  <svg
                    className="h-4 w-4 text-[var(--color-icon-muted)]"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M9 5l7 7-7 7"
                    />
                  </svg>
                </Link>
              </div>

              <div className="mt-5 border-t border-[var(--color-border-default)] pt-5">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-[var(--color-text-primary)]">
                      Encerrar Sessão
                    </p>
                    <p className="text-xs text-[var(--color-text-secondary)]">
                      Desconecte sua conta com segurança deste aparelho.
                    </p>
                  </div>
                  <LogoutButton />
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
