import { type FirebaseApp, getApp, getApps, initializeApp } from "firebase/app";
import {
  type Auth,
  browserSessionPersistence,
  connectAuthEmulator,
  initializeAuth,
  onAuthStateChanged,
  signInAnonymously,
  signOut,
  type User,
} from "firebase/auth";
import {
  connectFirestoreEmulator,
  disableNetwork,
  enableNetwork,
  type Firestore,
  initializeFirestore,
  memoryLocalCache,
} from "firebase/firestore";

import { firebaseEnv } from "~/env";

let firestoreClient: Firestore | undefined;
let authClient: Auth | undefined;
let anonymousPrincipalPromise: Promise<User> | undefined;
let analyticsStarted = false;

export function getFirebaseApp(): FirebaseApp | null {
  if (typeof window === "undefined" || !firebaseEnv.enabled) return null;
  if (getApps().length > 0) return getApp();

  return initializeApp({
    apiKey: firebaseEnv.apiKey,
    authDomain: firebaseEnv.authDomain,
    projectId: firebaseEnv.projectId,
    storageBucket: firebaseEnv.storageBucket,
    messagingSenderId: firebaseEnv.messagingSenderId,
    appId: firebaseEnv.appId,
    ...(firebaseEnv.measurementId ? { measurementId: firebaseEnv.measurementId } : {}),
  });
}

export function getFirebaseAuthClient(): Auth | null {
  if (authClient) return authClient;
  const app = getFirebaseApp();
  if (!app) return null;

  authClient = initializeAuth(app, {
    persistence: browserSessionPersistence,
  });
  if (firebaseEnv.enabled && firebaseEnv.useEmulators) {
    connectAuthEmulator(authClient, "http://127.0.0.1:9099", { disableWarnings: true });
  }
  return authClient;
}

export function ensureAnonymousPrincipal(): Promise<User | null> {
  const auth = getFirebaseAuthClient();
  if (!auth) return Promise.resolve(null);
  if (anonymousPrincipalPromise) return anonymousPrincipalPromise;

  anonymousPrincipalPromise = (async () => {
    await auth.authStateReady();
    if (auth.currentUser) return auth.currentUser;
    return (await signInAnonymously(auth)).user;
  })().catch((error) => {
    anonymousPrincipalPromise = undefined;
    throw error;
  });
  return anonymousPrincipalPromise;
}

/** Observe principal loss/rotation so runtime listeners can tear down first. */
export function subscribeFirebasePrincipal(onChange: (principal: User | null) => void): () => void {
  const auth = getFirebaseAuthClient();
  return auth ? onAuthStateChanged(auth, onChange) : () => undefined;
}

export function getFirestoreClient(): Firestore | null {
  if (firestoreClient) return firestoreClient;
  const app = getFirebaseApp();
  if (!app) return null;

  firestoreClient = initializeFirestore(app, { localCache: memoryLocalCache() });
  if (firebaseEnv.enabled && firebaseEnv.useEmulators) {
    connectFirestoreEmulator(firestoreClient, "127.0.0.1", 8080);
  }
  return firestoreClient;
}

export async function setFirestoreNetworkEnabled(enabled: boolean): Promise<void> {
  const firestore = getFirestoreClient();
  if (!firestore) return;
  if (enabled) await enableNetwork(firestore);
  else await disableNetwork(firestore);
}

/** Clear the browser-session principal only after listeners/retries are stopped. */
export async function signOutAnonymousPrincipal(): Promise<void> {
  const auth = getFirebaseAuthClient();
  anonymousPrincipalPromise = undefined;
  if (auth?.currentUser) await signOut(auth);
}

/** Replace a copied tab principal before creating a new isolated session. */
export async function rotateAnonymousPrincipal(): Promise<User | null> {
  const auth = getFirebaseAuthClient();
  if (!auth) return null;
  await auth.authStateReady();
  anonymousPrincipalPromise = undefined;
  if (auth.currentUser) await signOut(auth);
  return ensureAnonymousPrincipal();
}

export function startFirebaseAnalytics(): void {
  if (
    typeof window === "undefined" ||
    !firebaseEnv.enabled ||
    firebaseEnv.useEmulators ||
    !firebaseEnv.measurementId
  ) {
    return;
  }
  if (analyticsStarted) return;
  analyticsStarted = true;

  void (async () => {
    try {
      const app = getFirebaseApp();
      if (!app) return;
      const { getAnalytics, isSupported } = await import("firebase/analytics");
      if (await isSupported()) getAnalytics(app);
    } catch {
      // Analytics is optional and must never make the game fail to boot.
    }
  })();
}
