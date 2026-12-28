import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, sendPasswordResetEmail, EmailAuthProvider, reauthenticateWithCredential, updatePassword, type User } from 'firebase/auth';

const cfg = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string,
};
export const firebaseConfigured = !!(cfg.apiKey && cfg.projectId);
const app = firebaseConfigured ? initializeApp(cfg) : null;
export const auth = app ? getAuth(app) : null; // persistence defaults to local: the session survives app restarts

export const watchUser = (cb: (u: User | null) => void) => (auth ? onAuthStateChanged(auth, cb) : (cb(null), () => {}));
export const login = (e: string, p: string) => signInWithEmailAndPassword(auth!, e, p);
export const register = (e: string, p: string) => createUserWithEmailAndPassword(auth!, e, p);
export const logout = () => signOut(auth!);
export const resetPassword = (e: string) => sendPasswordResetEmail(auth!, e);
export async function changePassword(current: string, next: string) {
  const u = auth?.currentUser; if (!u?.email) throw new Error('Not signed in');
  await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, current));
  await updatePassword(u, next);
}
export const getToken = async () => { if (!auth?.currentUser) throw new Error('Not signed in'); return auth.currentUser.getIdToken(); };

export function authMessage(e: unknown): string {
  const code = (e as { code?: string })?.code ?? '';
  const map: Record<string, string> = {
    'auth/invalid-credential': 'Email or password is wrong.', 'auth/wrong-password': 'Email or password is wrong.',
    'auth/user-not-found': 'Email or password is wrong.', 'auth/email-already-in-use': 'This email already has an account. Sign in instead.',
    'auth/weak-password': 'Use a password of at least 6 characters.', 'auth/invalid-email': 'That email address looks wrong.',
    'auth/network-request-failed': 'No internet connection. Check your network and try again.', 'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
  };
  return map[code] ?? 'Could not complete that. Please try again.';
}
