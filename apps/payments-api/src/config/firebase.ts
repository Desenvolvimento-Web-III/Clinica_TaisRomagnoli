import { cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { parseFirebaseServiceAccountJson } from './firebase-credentials.js';

export function initializeFirebaseAdmin() {
  if (getApps().length) return getFirestore();
  const rawCredentials = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  const useEmulators =
    Boolean(process.env.FIRESTORE_EMULATOR_HOST) &&
    Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const credentials = rawCredentials ? parseFirebaseServiceAccountJson(rawCredentials) : null;
  if (!credentials && !useEmulators) {
    throw new Error('Configure FIREBASE_SERVICE_ACCOUNT_JSON ou os emuladores Firebase locais.');
  }
  const app = initializeApp({
    ...(credentials ? { credential: cert(credentials as ServiceAccount) } : {}),
    projectId: credentials?.project_id || process.env.FIREBASE_PROJECT_ID || 'demo-clinica-local',
  });
  return getFirestore(app);
}
