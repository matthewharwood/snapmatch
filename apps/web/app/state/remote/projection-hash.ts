import {
  CommandIdSchema,
  ContentHashSchema,
  ReplicaNamespaceSchema,
  RevisionSchema,
} from "@snapmatch/schemas";
import * as z from "zod";

export const ProjectionHashInputSchema = z
  .object({
    namespaceKey: ReplicaNamespaceSchema.shape.namespaceKey,
    committedRevision: RevisionSchema,
    pendingCommandIds: z.array(CommandIdSchema).max(64),
  })
  .strict();

/** One canonical digest contract for optimistic writes and receipt settlement. */
export async function computeProjectionHash(rawInput: unknown): Promise<string> {
  const input = ProjectionHashInputSchema.parse(rawInput);
  const pendingCommandIds = [...new Set(input.pendingCommandIds)].sort();
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      namespaceKey: input.namespaceKey,
      committedRevision: input.committedRevision,
      pendingCommandIds,
    }),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return ContentHashSchema.parse(hash);
}
