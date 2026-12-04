import { environment } from '@/config/env';
import { normalizarCpf, validarCpf } from '@clinica/shared';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '@/lib/firebase';
import { getAuthToken } from './agendamentos-service';

export interface PixPaymentData {
  agendamentoId: string;
  pagamentoId: string;
  status: string;
  valorEmCentavos: number;
  valorSinalEmCentavos?: number;
  valorCreditoAplicadoEmCentavos?: number;
  creditoRestanteEmCentavos?: number;
  qrCode?: string;
  qrCodeBase64?: string;
  expiraEm?: string;
}

export async function verificarCpfPerfilParaPix(): Promise<boolean> {
  const user = auth?.currentUser;
  if (!user || !db) return false;
  try {
    const snapshot = await getDoc(doc(db, 'clientes', user.uid));
    const cpf = snapshot.exists() ? snapshot.data().cpf : undefined;
    return typeof cpf === 'string' && validarCpf(normalizarCpf(cpf));
  } catch {
    return false;
  }
}

export async function solicitarPixMercadoPago(
  agendamentoId: string,
  creditoAgendamentoId: string | null = null,
): Promise<{ sucesso: boolean; dados?: PixPaymentData; erro?: string; codigoErro?: string }> {
  if (!environment.paymentsApiUrl) {
    return { sucesso: false, erro: 'A API de pagamentos não está configurada neste ambiente.' };
  }
  const token = await getAuthToken();
  if (!token) return { sucesso: false, erro: 'Entre na sua conta para gerar o Pix.' };

  try {
    const response = await fetch(`${environment.paymentsApiUrl}/api/payments/pix`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ agendamentoId, creditoAgendamentoId }),
    });
    const body = (await response.json()) as {
      dados?: PixPaymentData;
      error?: string;
      code?: string;
    };
    if (!response.ok || !body.dados) {
      return {
        sucesso: false,
        erro: body.error || 'Não foi possível gerar o Pix.',
        codigoErro: body.code,
      };
    }
    return { sucesso: true, dados: body.dados };
  } catch {
    return { sucesso: false, erro: 'Não foi possível conectar à API de pagamentos.' };
  }
}

export async function consultarPixMercadoPago(
  agendamentoId: string,
): Promise<{ sucesso: boolean; dados?: PixPaymentData; erro?: string }> {
  if (!environment.paymentsApiUrl) {
    return { sucesso: false, erro: 'A API de pagamentos não está configurada neste ambiente.' };
  }
  const token = await getAuthToken();
  if (!token) return { sucesso: false, erro: 'Sua sessão expirou. Entre novamente.' };

  try {
    const response = await fetch(
      `${environment.paymentsApiUrl}/api/payments/${encodeURIComponent(agendamentoId)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const body = (await response.json()) as { dados?: PixPaymentData; error?: string };
    if (!response.ok || !body.dados) {
      return { sucesso: false, erro: body.error || 'Não foi possível consultar o pagamento.' };
    }
    return { sucesso: true, dados: body.dados };
  } catch {
    return { sucesso: false, erro: 'Não foi possível consultar o pagamento.' };
  }
}
