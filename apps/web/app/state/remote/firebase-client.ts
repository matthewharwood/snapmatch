import { type FirebaseApp, getApp, getApps, initializeApp } from "firebase/app";
import {
  connectFirestoreEmulator,
  type Firestore,
  initializeFirestore,
  memoryLocalCache,
} from "firebase/firestore";

import { firebaseEnv } from "~/env";

let firestoreClient: Firestore | undefined;
let analyticsStarted = false;

export function getFirebaseApp(): FirebaseApp | null {
  if (!firebaseEnv.enabled) return null;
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
