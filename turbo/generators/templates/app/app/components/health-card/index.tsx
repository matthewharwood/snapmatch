import { useEffect, useState } from "react";

import { defineComponent } from "~/lib/define-component";
import {
  type FirestoreConnectionResult,
  probeFirestoreConnection,
} from "~/state/remote/connection-check";

import { HealthCardPropsSchema } from "./schema";

function getConnectionLabel(
  shouldCheckFirestore: boolean,
  connection: FirestoreConnectionResult | null,
): string {
  if (!shouldCheckFirestore) return "Firestore check disabled in component preview";
  if (!connection) return "Checking Firestore…";
  if (connection.status === "connected") {
    return `Firestore connected · ${connection.projectId}`;
  }
  if (connection.status === "disabled") return "Firebase not configured";
  return "Firestore unavailable";
}

export const HealthCard = defineComponent(HealthCardPropsSchema, (props) => {
  const shouldCheckFirestore = props.checkFirestore !== false;
  const [connection, setConnection] = useState<FirestoreConnectionResult | null>(null);

  useEffect(() => {
    if (!shouldCheckFirestore) return;
    let active = true;
    void probeFirestoreConnection().then((result) => {
      if (active) setConnection(result);
    });
    return () => {
      active = false;
    };
  }, [shouldCheckFirestore]);

  const connectionLabel = getConnectionLabel(shouldCheckFirestore, connection);

  return (
    <div className="rounded-card bg-brand-500 p-4 text-white shadow-md">
      <p className="font-display">toolchain healthy</p>
      <p className="mt-1 text-sm" aria-live="polite">
        {connectionLabel}
      </p>
    </div>
  );
});
