import { doc, getDocFromServer, serverTimestamp, setDoc, Timestamp } from "firebase/firestore";
import * as z from "zod";

import { firebaseEnv } from "~/env";

import { getFirestoreClient, startFirebaseAnalytics } from "./firebase-client";

const ConnectionSentinelSchema = z
  .object({
    createdAt: z.instanceof(Timestamp),
  })
  .strict();

export const FirestoreConnectionResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("connected"),
    projectId: z.string().min(1),
    createdAt: z.date(),
  }),
  z.object({ status: z.literal("disabled") }),
  z.object({ status: z.literal("error") }),
]);
export type FirestoreConnectionResult = z.infer<typeof FirestoreConnectionResultSchema>;

async function readSentinel(): Promise<Date | null> {
  const firestore = getFirestoreClient();
  if (!firestore) return null;
  const snapshot = await getDocFromServer(doc(firestore, "connectionChecks", "web"));
  if (!snapshot.exists()) return null;
  return ConnectionSentinelSchema.parse(snapshot.data()).createdAt.toDate();
}

export async function probeFirestoreConnection(): Promise<FirestoreConnectionResult> {
  if (!firebaseEnv.enabled) return { status: "disabled" };

  try {
    startFirebaseAnalytics();
    let createdAt = await readSentinel();
    if (!createdAt) {
      const firestore = getFirestoreClient();
      if (!firestore) return { status: "disabled" };
      try {
        await setDoc(doc(firestore, "connectionChecks", "web"), {
          createdAt: serverTimestamp(),
        });
      } catch {
        // Two first-time clients can race. The Rules allow only create, so the
        // loser re-reads the winner's immutable document instead of updating it.
      }
      createdAt = await readSentinel();
    }

    if (!createdAt) return { status: "error" };
    return FirestoreConnectionResultSchema.parse({
      status: "connected",
      projectId: firebaseEnv.projectId,
      createdAt,
    });
  } catch {
    return { status: "error" };
  }
}
