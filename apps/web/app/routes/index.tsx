import {
  type Game,
  GameIdSchema,
  MAX_GAME_PARTICIPANTS,
  MAX_MATCHMAKING_GAMES,
  MAX_MATCHMAKING_SEATS,
  type OutboxEntry,
} from "@snapmatch/schemas";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import { useEffect, useRef, useState, useTransition } from "react";

import { HealthCard } from "~/components/health-card";
import { LandingPage } from "~/components/landing-page";
import type { RhombusSlotProps } from "~/components/rhombus-links/schema";
import { env } from "~/env";
import { buildSeoLinks } from "~/lib/seo";
import {
  activeSessionPointerAtom,
  activeWorldAtom,
  appStore,
  currentPlayerSessionAtom,
  openPendingGamesAtom,
  uiClockEpochMillisecondsAtom,
} from "~/state/atoms";
import { canCreateMatchmakingGame, rotateMatchmakingCandidates } from "~/state/matchmaking";
import { elapsedQueueSeconds } from "~/state/queue-time";
import { shouldReconcileLobbyMembership } from "~/state/remote/membership-reconciliation";
import {
  discoverInvitedGame,
  ensureLobbyPlayerSession,
  submitGameCommandIntent,
  waitForGameCommandSettlement,
} from "~/state/remote/remote-sync-host";
import { defaultPlayerDisplayName } from "~/state/remote/snapmatch-session-runtime";

function openGameSlots(
  games: readonly Game[],
  createGame: () => void,
  openGame: (gameId: Game["id"]) => void,
  disabled: boolean,
  now: number | null,
): RhombusSlotProps[] {
  return Array.from({ length: MAX_MATCHMAKING_GAMES }, (_, index) => {
    const game = games[index];
    if (game === undefined) {
      return {
        id: `empty-game-${index + 1}`,
        kind: "button",
        onClick: createGame,
        disabled,
        busy: disabled,
        accessibleLabel: `Game slot ${index + 1}, 0 of ${MAX_GAME_PARTICIPANTS} players. Open and join`,
        content: { title: `0 / ${MAX_GAME_PARTICIPANTS}`, detail: "OPEN" },
      };
    }
    const secondsElapsed = elapsedQueueSeconds(game.createdAt.epochMilliseconds, now);
    if (game.participantCount >= MAX_GAME_PARTICIPANTS) {
      return {
        id: game.id,
        kind: "placeholder",
        state: "occupied",
        accessibleLabel: `Active game ${game.id} is full with ${game.participantCount} of ${MAX_GAME_PARTICIPANTS} players after waiting ${secondsElapsed} seconds`,
        content: {
          title: `${game.participantCount} / ${MAX_GAME_PARTICIPANTS}`,
          detail: `FULL · ${secondsElapsed}s`,
        },
      };
    }
    return {
      id: game.id,
      kind: "button",
      onClick: () => openGame(game.id),
      disabled,
      busy: disabled,
      accessibleLabel: disabled
        ? `Active game ${game.id}, ${game.participantCount} of ${MAX_GAME_PARTICIPANTS} players, waiting ${secondsElapsed} seconds, is temporarily unavailable`
        : `Join active game ${game.id} with ${game.participantCount} of ${MAX_GAME_PARTICIPANTS} players, waiting ${secondsElapsed} seconds`,
      content: {
        title: `${game.participantCount} / ${MAX_GAME_PARTICIPANTS}`,
        detail: `JOIN · ${secondsElapsed}s`,
      },
    };
  });
}

function terminalCommandMessage(entry: OutboxEntry): string {
  if (entry.status === "rejected") return entry.receipt.message;
  if (entry.status === "dead-letter") {
    return entry.lastError ?? "The matchmaking command expired before it could be confirmed.";
  }
  return "The matchmaking command could not be verified safely.";
}

export const Route = createFileRoute("/")({
  head: () => ({ links: buildSeoLinks({ path: "/" }) }),
  component: Home,
});

function Home() {
  const navigate = useNavigate({ from: "/" });
  const pointer = useAtomValue(activeSessionPointerAtom);
  const player = useAtomValue(currentPlayerSessionAtom);
  const games = useAtomValue(openPendingGamesAtom);
  const now = useAtomValue(uiClockEpochMillisecondsAtom);
  const visibleGames = games.slice(0, MAX_MATCHMAKING_GAMES);
  const [feedback, setFeedback] = useState<string>();
  const matchmakingRound = useRef(0);
  const [isPending, startTransition] = useTransition();
  const needsLobbyReconciliation =
    pointer !== null &&
    (pointer.gameId !== null ||
      (player?.id === pointer.playerSessionId && player.state === "game"));
  const shouldReconcileMembership = shouldReconcileLobbyMembership(
    needsLobbyReconciliation,
    isPending,
  );
  const interactionDisabled = isPending || needsLobbyReconciliation;
  const playerLabel =
    player?.displayName ??
    (pointer === null ? "PLAYER.-----" : defaultPlayerDisplayName(pointer.playerSessionId));
  let primaryActionLabel = "JOIN THE FIGHT";
  if (isPending) primaryActionLabel = "MATCHING...";
  else if (needsLobbyReconciliation) primaryActionLabel = "LEAVING...";

  // A join acknowledged after History Back is compensated by the same exact
  // leave flow as the explicit Leave action.
  useEffect(() => {
    if (!shouldReconcileMembership) return;
    let cancelled = false;
    let retryTimer: number | undefined;
    const reconcileMembership = async () => {
      try {
        await ensureLobbyPlayerSession();
      } catch (error) {
        if (cancelled) return;
        setFeedback(error instanceof Error ? error.message : "Unable to leave the previous match.");
        retryTimer = window.setTimeout(reconcileMembership, 1_000);
      }
    };
    void reconcileMembership();
    return () => {
      cancelled = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [shouldReconcileMembership]);

  const createAndOpenGame = async () => {
    if (!canCreateMatchmakingGame(appStore.get(openPendingGamesAtom).length)) {
      throw new Error(
        `All ${MAX_MATCHMAKING_GAMES} match queues are active. Join one of the ${MAX_MATCHMAKING_SEATS} available seats instead.`,
      );
    }
    const command = await submitGameCommandIntent({
      kind: "create-game",
      catalogVersion: appStore.get(activeWorldAtom)?.publishedCatalogVersion ?? 1,
    });
    const settlement = await waitForGameCommandSettlement(command);
    if (settlement.status !== "acknowledged") {
      throw new Error(terminalCommandMessage(settlement));
    }
    // oxlint-disable-next-line react-doctor/tanstack-start-no-navigate-in-render -- This helper runs only from click-triggered Transition Actions, never during render.
    await navigate({
      to: "/match/$gameId",
      params: { gameId: GameIdSchema.parse(command.gameId) },
    });
  };

  const createGame = () => {
    setFeedback("Preparing your player session...");
    startTransition(async () => {
      try {
        await ensureLobbyPlayerSession();
        setFeedback(undefined);
        await createAndOpenGame();
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : "Unable to create the match.");
      }
    });
  };

  const openGame = (gameId: Game["id"]) => {
    setFeedback("Preparing your player session...");
    startTransition(async () => {
      try {
        await ensureLobbyPlayerSession();
        setFeedback(undefined);
        // oxlint-disable-next-line react-doctor/tanstack-start-no-navigate-in-render -- This helper runs only from a room-card click Transition Action, never during render.
        await navigate({ to: "/match/$gameId", params: { gameId } });
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : "Unable to open this match.");
      }
    });
  };

  const joinFight = () => {
    setFeedback("Preparing your player session...");
    startTransition(async () => {
      try {
        const confirmedPlayer = await ensureLobbyPlayerSession();
        const availableGames = appStore
          .get(openPendingGamesAtom)
          .filter(
            (game) =>
              game.participantCount < MAX_GAME_PARTICIPANTS &&
              game.createdBySessionId !== confirmedPlayer.id,
          )
          .slice(0, MAX_MATCHMAKING_GAMES);
        const candidates = rotateMatchmakingCandidates(
          availableGames,
          confirmedPlayer.id,
          matchmakingRound.current,
        );
        matchmakingRound.current += 1;

        for (const candidate of candidates) {
          setFeedback("Finding the next open match...");
          const game = await discoverInvitedGame(candidate.id);
          if (
            game?.status !== "pending" ||
            game.createdBySessionId === confirmedPlayer.id ||
            game.participantCount >= MAX_GAME_PARTICIPANTS ||
            game.pendingEndsAt.epochMilliseconds <= Date.now()
          ) {
            continue;
          }
          if (game.rightPerformerSessionId !== null) {
            setFeedback("Opening an existing match queue...");
            // The match route presents the explicit audience-consent action.
            // oxlint-disable-next-line react-doctor/tanstack-start-no-navigate-in-render -- This branch is reached only from the Join click Action, never during render.
            await navigate({ to: "/match/$gameId", params: { gameId: game.id } });
            return;
          }
          const command = await submitGameCommandIntent({
            kind: "join-as-performer",
            gameId: game.id,
            expectedGameRevision: game.revision,
          });
          setFeedback("Joining the match queue...");
          const settlement = await waitForGameCommandSettlement(command);
          if (settlement.status === "acknowledged") {
            // oxlint-disable-next-line react-doctor/tanstack-start-no-navigate-in-render -- This branch is reached only from the Join click Action, never during render.
            await navigate({ to: "/match/$gameId", params: { gameId: game.id } });
            return;
          }
          if (settlement.status !== "rejected") {
            throw new Error(terminalCommandMessage(settlement));
          }
        }

        if (!canCreateMatchmakingGame(appStore.get(openPendingGamesAtom).length)) {
          setFeedback(
            `All ${MAX_MATCHMAKING_GAMES} match queues are active. Choose a queue with an open seat.`,
          );
          return;
        }
        setFeedback("Opening a new match queue...");
        await createAndOpenGame();
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : "Unable to enter matchmaking.");
      }
    });
  };

  return (
    <>
      <LandingPage
        navigation={{
          logo: { href: "/", name: env.VITE_GAME_TITLE.toUpperCase() },
          center: {
            kind: "menu",
            items: [
              { href: "#hero", label: "HERO" },
              { href: "/?view=leaderboard", label: "LEADERBOARD" },
              { href: "/?view=events", label: "EVENTS" },
              { href: "/?view=shop", label: "SHOP" },
            ],
          },
          avatar: { href: "/?view=profile", label: playerLabel },
        }}
        hero={{
          titleLines: ["SNAP", "MATCH"],
          description: "A Social performance battle where you roast and vote",
          primaryAction: {
            kind: "button",
            label: primaryActionLabel,
            variant: "primary",
            onClick: joinFight,
            disabled: interactionDisabled,
            busy: interactionDisabled,
          },
          secondaryAction: {
            kind: "button",
            label: "Create Room",
            variant: "secondary",
            onClick: createGame,
            disabled: interactionDisabled,
          },
          feedback: shouldReconcileMembership ? "Leaving your previous match..." : feedback,
        }}
        games={{
          id: "games",
          label: `Eight game queues with up to ${MAX_MATCHMAKING_SEATS} total seats`,
          slots: openGameSlots(visibleGames, createGame, openGame, interactionDisabled, now),
        }}
      />
      <div hidden>
        <HealthCard />
      </div>
    </>
  );
}
