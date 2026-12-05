import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { getFirebaseErrorCode } from '@/lib/firebase-error';
import { isAuthAndDbAvailable, registerClientAccount } from '@/services/auth-service';

const registerSchema = z
  .object({
    nome: z
      .string()
      .min(1, 'O nome é obrigatório')
      .min(3, 'O nome deve ter pelo menos 3 caracteres')
      .regex(/^[A-Za-zÀ-ÖØ-öø-ÿ\s]+$/, 'O nome deve conter apenas letras'),
    telefone: z
      .string()
      .min(1, 'O telefone é obrigatório')
      .regex(/^\(\d{2}\)\d{5}-\d{4}$/, 'Formato de telefone inválido. Use (XX)XXXXX-XXXX'),
    email: z.string().min(1, 'O e-mail é obrigatório').email('Insira um e-mail válido'),
    senha: z
      .string()
      .min(1, 'A senha é obrigatória')
      .min(6, 'A senha deve ter pelo menos 6 caracteres'),
    confirmarSenha: z.string().min(1, 'A confirmação da senha é obrigatória'),
  })
  .refine((data) => data.senha === data.confirmarSenha, {
    message: 'As senhas não coincidem',
    path: ['confirmarSenha'],
  });

export type RegisterFormData = z.infer<typeof registerSchema>;

const initialFormData: RegisterFormData = {
  nome: '',
  telefone: '',
  email: '',
  senha: '',
  confirmarSenha: '',
};

function formatTelefone(value: string) {
  const cleaned = value.replace(/\D/g, '').slice(0, 11);
  if (cleaned.length <= 2) return cleaned ? `(${cleaned}` : '';
  if (cleaned.length <= 7) return `(${cleaned.slice(0, 2)})${cleaned.slice(2)}`;
  return `(${cleaned.slice(0, 2)})${cleaned.slice(2, 7)}-${cleaned.slice(7)}`;
}

/**
 * Controller da tela de cadastro: gerencia máscara de telefone, validação, criação da conta e redirecionamento.
 */
export function useRegisterController() {
  const navigate = useNavigate();
  const [formData, setFormData] = useState<RegisterFormData>(initialFormData);
  const [errors, setErrors] = useState<Partial<Record<keyof RegisterFormData, string>>>({});
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [visiblePasswords, setVisiblePasswords] = useState({ senha: false, confirmarSenha: false });

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = event.target;
    setFormData((current) => ({
      ...current,
      [name]: name === 'telefone' ? formatTelefone(value) : value,
    }));
    if (errors[name as keyof RegisterFormData]) {
      setErrors((current) => ({ ...current, [name]: undefined }));
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setGeneralError(null);
    const result = registerSchema.safeParse(formData);

    if (!result.success) {
      const fieldErrors: Partial<Record<keyof RegisterFormData, string>> = {};
      result.error.issues.forEach((issue) => {
        const path = issue.path[0] as keyof RegisterFormData;
        fieldErrors[path] ??= issue.message;
      });
      setErrors(fieldErrors);
      return;
    }

    setErrors({});
    if (!isAuthAndDbAvailable()) {
      setGeneralError('Firebase não configurado neste ambiente.');
      return;
    }

    setLoading(true);
    try {
      await registerClientAccount({
        nome: formData.nome,
        telefone: formData.telefone,
        email: formData.email,
        senha: formData.senha,
      });
      navigate('/perfil', { replace: true });
    } catch (error: unknown) {
      const errorCode = getFirebaseErrorCode(error);
      if (errorCode === 'auth/email-already-in-use') {
        setErrors((current) => ({ ...current, email: 'Este e-mail já está em uso' }));
      } else if (errorCode === 'auth/invalid-email') {
        setErrors((current) => ({ ...current, email: 'Insira um e-mail válido' }));
      } else if (errorCode === 'auth/weak-password') {
        setErrors((current) => ({ ...current, senha: 'A senha é muito fraca' }));
      } else {
        setGeneralError('Ocorreu um erro ao realizar o cadastro. Tente novamente.');
      }
    } finally {
      setLoading(false);
    }
  };

  const togglePasswordVisibility = (field: 'senha' | 'confirmarSenha') => {
    setVisiblePasswords((current) => ({ ...current, [field]: !current[field] }));
  };

  return {
    formData,
    errors,
    generalError,
    loading,
    visiblePasswords,
    togglePasswordVisibility,
    handleChange,
    handleSubmit,
  };
}
