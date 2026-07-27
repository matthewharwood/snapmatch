import type { ActiveSessionPointer, Game, PlayerSession } from "@snapmatch/schemas";

/**
 * Home compensates membership only while it is idle. A successful create/join
 * confirms Game membership before its intentional route navigation commits,
 * so treating that short overlap as History Back would immediately leave the
 * room that was just entered.
 */
export function shouldReconcileLobbyMembership(
  needsLobbyReconciliation: boolean,
  intentionalNavigationPending: boolean,
): boolean {
  return needsLobbyReconciliation && !intentionalNavigationPending;
}

/**
 * Pure route-to-membership decision. Firestore-confirmed PlayerSession state is
 * authoritative; pointer and Game snapshots must agree before a route acts.
 */
export function decideMembershipForDesiredGame(
  pointer: ActiveSessionPointer | null,
  player: PlayerSession | null,
  activeGame: Game | null,
  desiredGameId: Game["id"] | null,
  acceptedLeaveGameId: Game["id"] | null = null,
) {
  if (pointer === null || player === null || pointer.playerSessionId !== player.id) {
    return { state: "wait" } as const;
  }
  if (pointer.gameId === null && player.state === "lobby") {
    return desiredGameId === null
      ? ({ state: "ready-lobby", player } as const)
      : ({ state: "join-game", gameId: desiredGameId, player } as const);
  }
  if (
    pointer.gameId !== null &&
    player.state === "game" &&
    player.currentGameId === pointer.gameId
  ) {
    if (acceptedLeaveGameId === pointer.gameId) {
      return { state: "await-lobby", gameId: pointer.gameId, player } as const;
    }
    if (desiredGameId === pointer.gameId) {
      return { state: "ready-game", gameId: pointer.gameId, player } as const;
    }
    if (
      activeGame?.id === pointer.gameId &&
      activeGame.status === "pending" &&
      activeGame.endedAt === null &&
      activeGame.expiresAt === null
    ) {
      return {
        state: "leave-game",
        gameId: activeGame.id,
        expectedGameRevision: activeGame.revision,
        player,
      } as const;
    }
  }
  return { state: "wait" } as const;
}
