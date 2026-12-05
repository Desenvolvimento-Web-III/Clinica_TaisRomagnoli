import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { getFirebaseErrorCode } from '@/lib/firebase-error';
import {
  isAuthAvailable,
  loginWithEmail,
  loginWithGoogle,
  resolvePostLoginDestination,
} from '@/services/auth-service';
import {
  clearSessionTerminatedReason,
  getSessionTerminatedReason,
  MENSAGEM_DESCONEXAO_OUTRO_DISPOSITIVO,
  MOTIVO_OUTRO_DISPOSITIVO,
} from '@/services/sessoes-service';

const loginSchema = z.object({
  email: z.string().min(1, 'O e-mail é obrigatório').email('Insira um e-mail válido'),
  senha: z
    .string()
    .min(1, 'A senha é obrigatória')
    .min(6, 'A senha deve ter pelo menos 6 caracteres'),
});

export type LoginFormData = z.infer<typeof loginSchema>;

/**
 * Controller da tela de login: gerencia estado do formulário, autenticação por e-mail/Google e redirecionamento.
 */
export function useLoginController() {
  const navigate = useNavigate();
  const location = useLocation();
  const [formData, setFormData] = useState<LoginFormData>({ email: '', senha: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof LoginFormData, string>>>({});
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [sessionWarning] = useState<string | null>(() => {
    const reason = getSessionTerminatedReason();
    if (reason === MOTIVO_OUTRO_DISPOSITIVO) {
      clearSessionTerminatedReason();
      return MENSAGEM_DESCONEXAO_OUTRO_DISPOSITIVO;
    }
    return null;
  });
  const [loading, setLoading] = useState(false);
  const [showSenha, setShowSenha] = useState(false);

  const fromPath = (location.state as { from?: { pathname?: string } })?.from?.pathname;

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = event.target;
    setFormData((current) => ({ ...current, [name]: value }));
    if (errors[name as keyof LoginFormData]) {
      setErrors((current) => ({ ...current, [name]: undefined }));
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setGeneralError(null);
    const result = loginSchema.safeParse(formData);

    if (!result.success) {
      const fieldErrors: Partial<Record<keyof LoginFormData, string>> = {};
      result.error.issues.forEach((issue) => {
        const path = issue.path[0] as keyof LoginFormData;
        fieldErrors[path] ??= issue.message;
      });
      setErrors(fieldErrors);
      return;
    }

    setErrors({});
    if (!isAuthAvailable()) {
      setGeneralError('Firebase não configurado neste ambiente.');
      return;
    }

    setLoading(true);
    let loginAutenticado = false;
    try {
      const cleanEmail = formData.email.trim();
      const credential = await loginWithEmail(cleanEmail, formData.senha);
      loginAutenticado = Boolean(credential?.user);
      const target = await resolvePostLoginDestination({
        credential,
        fallbackEmail: cleanEmail,
        fromPath,
      });
      navigate(target, { replace: true });
    } catch (error: unknown) {
      if (loginAutenticado) {
        navigate('/perfil', { replace: true });
        return;
      }
      const errorCode = getFirebaseErrorCode(error);
      if (
        errorCode === 'auth/invalid-credential' ||
        errorCode === 'auth/wrong-password' ||
        errorCode === 'auth/user-not-found' ||
        errorCode === 'auth/invalid-email'
      ) {
        setGeneralError('E-mail ou senha incorretos.');
      } else if (errorCode === 'auth/too-many-requests') {
        setGeneralError(
          'Muitas tentativas sem sucesso. Aguarde alguns instantes e tente novamente.',
        );
      } else if (errorCode === 'auth/user-disabled') {
        setGeneralError('Esta conta foi desativada. Entre em contato com a clínica.');
      } else if (errorCode === 'auth/network-request-failed') {
        setGeneralError(
          'Falha de conexão com o servidor. Verifique sua conexão com a internet e tente novamente.',
        );
      } else {
        setGeneralError('Ocorreu um erro ao tentar entrar. Tente novamente.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setGeneralError(null);
    setErrors({});
    if (!isAuthAvailable()) {
      setGeneralError('Firebase não configurado neste ambiente.');
      return;
    }

    setLoading(true);
    try {
      const credential = await loginWithGoogle();
      const target = await resolvePostLoginDestination({ credential, fromPath });
      navigate(target, { replace: true });
    } catch (error: unknown) {
      const errorCode = getFirebaseErrorCode(error);
      if (
        errorCode === 'auth/popup-closed-by-user' ||
        errorCode === 'auth/cancelled-popup-request'
      ) {
        return;
      }
      if (errorCode === 'auth/unauthorized-domain') {
        setGeneralError('Este domínio ainda não está autorizado no Firebase Authentication.');
      } else if (errorCode === 'auth/operation-not-allowed') {
        setGeneralError('O login com Google ainda não está ativado no Firebase Authentication.');
      } else if (errorCode === 'auth/account-exists-with-different-credential') {
        setGeneralError('Este e-mail já possui uma conta. Entre usando o método cadastrado.');
      } else if (errorCode === 'auth/popup-blocked') {
        setGeneralError(
          'O navegador bloqueou a janela do Google. Permita pop-ups e tente novamente.',
        );
      } else {
        setGeneralError('Não foi possível entrar com Google. Tente novamente.');
      }
    } finally {
      setLoading(false);
    }
  };

  const toggleShowSenha = () => setShowSenha((current) => !current);

  return {
    formData,
    errors,
    generalError,
    sessionWarning,
    loading,
    showSenha,
    toggleShowSenha,
    handleChange,
    handleSubmit,
    handleGoogleSignIn,
  };
}
