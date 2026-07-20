import {
  type ActiveSessionPointer,
  ActiveSessionPointerSchema,
  buildReplicaNamespaceKey,
  type PlayerSession,
} from "@snapmatch/schemas";

/** Pure mapping used only after a server-confirmed PlayerSession IDB commit. */
export function pointerForConfirmedPlayerSession(
  pointer: ActiveSessionPointer,
  player: PlayerSession,
): ActiveSessionPointer | null {
  if (pointer.playerSessionId !== player.id) return null;
  const gameId = player.state === "game" ? player.currentGameId : null;
  if ((player.state !== "game" && player.state !== "lobby") || gameId === pointer.gameId) {
    return null;
  }
  return ActiveSessionPointerSchema.parse({
    ...pointer,
    namespaceKey: buildReplicaNamespaceKey({ ...pointer, gameId }),
    gameId,
    updatedAt:
      player.updatedAt.epochMilliseconds > pointer.updatedAt.epochMilliseconds
        ? player.updatedAt
        : pointer.updatedAt,
  });
}
