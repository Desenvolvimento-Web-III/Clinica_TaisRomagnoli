import { useState, type ChangeEvent, type FormEvent } from 'react';
import { z } from 'zod';
import { getFirebaseErrorCode } from '@/lib/firebase-error';
import { isAuthAvailable, sendPasswordReset } from '@/services/auth-service';

const forgotPasswordSchema = z.object({
  email: z.string().min(1, 'O e-mail é obrigatório').email('Insira um e-mail válido'),
});

export type ForgotPasswordFormData = z.infer<typeof forgotPasswordSchema>;

/**
 * Controller da tela de recuperação de senha: gerencia validação, envio e estados de retorno.
 */
export function useForgotPasswordController() {
  const [formData, setFormData] = useState<ForgotPasswordFormData>({ email: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof ForgotPasswordFormData, string>>>({});
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [sentEmail, setSentEmail] = useState('');

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = event.target;
    setFormData((current) => ({ ...current, [name]: value }));
    if (errors[name as keyof ForgotPasswordFormData]) {
      setErrors((current) => ({ ...current, [name]: undefined }));
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setGeneralError(null);
    const result = forgotPasswordSchema.safeParse(formData);

    if (!result.success) {
      const fieldErrors: Partial<Record<keyof ForgotPasswordFormData, string>> = {};
      result.error.issues.forEach((issue) => {
        const path = issue.path[0] as keyof ForgotPasswordFormData;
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
    try {
      const cleanEmail = formData.email.trim();
      await sendPasswordReset(cleanEmail);
      setSentEmail(cleanEmail);
      setIsSuccess(true);
    } catch (error: unknown) {
      const errorCode = getFirebaseErrorCode(error);
      if (errorCode === 'auth/invalid-email') {
        setErrors({ email: 'Insira um e-mail válido' });
      } else if (errorCode === 'auth/user-not-found') {
        // Por proteção contra enumeração de e-mails, também exibe sucesso
        setSentEmail(formData.email.trim());
        setIsSuccess(true);
      } else if (errorCode === 'auth/too-many-requests') {
        setGeneralError(
          'Muitas tentativas em pouco tempo. Aguarde alguns instantes e tente novamente.',
        );
      } else if (errorCode === 'auth/network-request-failed') {
        setGeneralError(
          'Falha de conexão com o servidor. Verifique sua conexão com a internet e tente novamente.',
        );
      } else {
        setGeneralError('Ocorreu um erro ao enviar o e-mail de recuperação. Tente novamente.');
      }
    } finally {
      setLoading(false);
    }
  };

  const resetSuccess = () => {
    setIsSuccess(false);
    setFormData({ email: '' });
  };

  return {
    formData,
    errors,
    generalError,
    loading,
    isSuccess,
    sentEmail,
    handleChange,
    handleSubmit,
    resetSuccess,
  };
}
