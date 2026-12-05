import {
  createUserWithEmailAndPassword,
  getIdTokenResult,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
  type UserCredential,
} from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { fichaAnamneseSchema } from '@/features/anamnese/schemas/anamnese-schema';
import { initializeProfileNotifications } from '@/features/notifications/notifications-store';
import { auth, db } from '@/lib/firebase';
import { isAdministratorEmail } from '@/routes/admin-access';
import { obterFichaAnamneseApi } from '@/services/anamnese-service';
import { iniciarSessaoUnicaNoBackend } from '@/services/sessoes-service';

export function isAuthAvailable(): boolean {
  return Boolean(auth);
}

export function isAuthAndDbAvailable(): boolean {
  return Boolean(auth && db);
}

/**
 * Autentica um usuário com e-mail e senha no Firebase Auth.
 */
export async function loginWithEmail(email: string, senha: string): Promise<UserCredential> {
  if (!auth) {
    throw new Error('Firebase não configurado neste ambiente.');
  }
  return signInWithEmailAndPassword(auth, email, senha);
}

/**
 * Autentica um usuário via pop-up do Google no Firebase Auth.
 */
export async function loginWithGoogle(): Promise<UserCredential> {
  if (!auth) {
    throw new Error('Firebase não configurado neste ambiente.');
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return signInWithPopup(auth, provider);
}

/**
 * Envia o e-mail de redefinição de senha pelo Firebase Auth.
 */
export async function sendPasswordReset(email: string): Promise<void> {
  if (!auth) {
    throw new Error('Firebase não configurado neste ambiente.');
  }
  await sendPasswordResetEmail(auth, email);
}

/**
 * Cria conta no Firebase Auth, atualiza perfil e persiste o documento inicial do cliente no Firestore.
 */
export async function registerClientAccount(params: {
  nome: string;
  telefone: string;
  email: string;
  senha: string;
}): Promise<void> {
  if (!auth || !db) {
    throw new Error('Firebase não configurado neste ambiente.');
  }
  const cleanName = params.nome.trim();
  const userCredential = await createUserWithEmailAndPassword(auth, params.email, params.senha);
  await updateProfile(userCredential.user, { displayName: cleanName });
  await setDoc(doc(db, 'clientes', userCredential.user.uid), {
    uid: userCredential.user.uid,
    nome: cleanName,
    telefone: params.telefone,
    email: params.email,
    role: 'cliente',
    status: 'ativo',
    createdAt: new Date().toISOString(),
  });
  initializeProfileNotifications(userCredential.user.uid, cleanName);
}

/**
 * Registra sessão única, verifica claims/perfil/anamnese e resolve a rota de destino pós-login.
 */
export async function resolvePostLoginDestination(params: {
  credential: UserCredential;
  fallbackEmail?: string;
  fromPath?: string;
}): Promise<string> {
  const { credential, fallbackEmail, fromPath } = params;
  const user = credential?.user;
  const email = user?.email?.trim() || fallbackEmail?.trim() || '';

  if (user && typeof user.getIdToken === 'function') {
    try {
      const token = await user.getIdToken();
      await iniciarSessaoUnicaNoBackend(token);
    } catch (sessError) {
      console.warn('Aviso: falha não bloqueante ao registrar sessão única no login:', sessError);
    }
  }

  let isAdmin = isAdministratorEmail(email);
  if (user) {
    try {
      const tokenResult = await getIdTokenResult(user);
      isAdmin = tokenResult.claims.role === 'admin' || tokenResult.claims.admin === true || isAdmin;
    } catch {
      // Mantém a verificação existente baseada no e-mail quando não for possível ler as claims.
    }
  }

  // O perfil é necessário para que as regras permitam criar agendamentos. Contas admin
  // não são adicionadas à coleção de clientes.
  let requiresProfile = Boolean(user && !isAdmin);
  if (user && !isAdmin && db) {
    try {
      const clientRef = doc(db, 'clientes', user.uid);
      const clientSnapshot = await getDoc(clientRef);
      if (!clientSnapshot.exists()) {
        requiresProfile = true;
        await setDoc(clientRef, {
          uid: user.uid,
          nome: user.displayName?.trim() || 'Cliente Google',
          ...(email ? { email } : {}),
          role: 'cliente',
          status: 'ativo',
          createdAt: new Date().toISOString(),
        });
      } else {
        const clientData = clientSnapshot.data();
        requiresProfile = !String(clientData.telefone ?? '')
          .replace(/\D/g, '')
          .match(/^\d{10,11}$/);
      }

      const ficha = await obterFichaAnamneseApi(user.uid);
      requiresProfile ||= !(
        ficha.sucesso &&
        ficha.dados &&
        fichaAnamneseSchema.safeParse(ficha.dados).success
      );
    } catch {
      // Não invalida o login por uma falha temporária ao consultar o perfil.
      requiresProfile = true;
    }
  }

  if (isAdmin) {
    return fromPath && fromPath.startsWith('/admin') ? fromPath : '/admin';
  }
  if (requiresProfile) {
    return '/perfil';
  }
  return fromPath && fromPath !== '/login' ? fromPath : '/servicos';
}
