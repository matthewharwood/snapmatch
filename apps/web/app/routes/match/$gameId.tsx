import {
  GameIdSchema,
  MAX_GAME_PARTICIPANTS,
  type OutboxEntry,
  type Participant,
  type Revision,
} from "@snapmatch/schemas";
import { createFileRoute, useBlocker, useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import { useEffect, useRef, useState, useTransition } from "react";
import * as z from "zod";

import { MatchQueuePage } from "~/components/match-queue-page";
import type { RhombusSlotProps } from "~/components/rhombus-links/schema";
import { env } from "~/env";
import { buildSeoLinks } from "~/lib/seo";
import {
  activeGameAtom,
  activeSessionPointerAtom,
  currentPlayerSessionAtom,
  openPendingGamesAtom,
  participantsAtom,
  uiClockEpochMillisecondsAtom,
} from "~/state/atoms";
import { elapsedQueueSeconds } from "~/state/queue-time";
import {
  discoverInvitedGame,
  ensureLobbyPlayerSession,
  queueCurrentGameLeave,
  submitGameCommandIntent,
  waitForGameCommandSettlement,
} from "~/state/remote/remote-sync-host";
import { defaultPlayerDisplayName } from "~/state/remote/snapmatch-session-runtime";

const INVITE_RETRY_LIMIT = 60;
const INVITE_RETRY_DELAY_MS = 1_000;

const MatchParamsSchema = z.strictObject({ gameId: GameIdSchema });

function participantSlots(participants: readonly Participant[]): RhombusSlotProps[] {
  return Array.from({ length: MAX_GAME_PARTICIPANTS }, (_, index) => {
    const participant = participants[index];
    return participant === undefined
      ? {
          id: `waiting-player-${index + 1}`,
          kind: "placeholder",
          state: "empty",
          accessibleLabel: `Waiting for player ${index + 1}`,
          content: { title: "OPEN", detail: `SEAT ${index + 1}` },
        }
      : {
          id: participant.playerSessionId,
          kind: "placeholder",
          state: "occupied",
          accessibleLabel: `${participant.displayNameSnapshot} joined as ${participant.role}`,
          content: {
            title: participant.displayNameSnapshot,
            detail: participant.role === "performer" ? "PERFORMER" : "AUDIENCE",
          },
        };
  });
}

function inviteLabel(inviteUrl: string): string {
  const url = new URL(inviteUrl);
  const gameId = url.pathname.split("/").at(-1) ?? "";
  return `INVITE: ${url.host.toUpperCase()}/MATCH/${gameId.slice(0, 8).toUpperCase()}…`;
}

function terminalCommandMessage(entry: OutboxEntry): string {
  if (entry.status === "rejected") return entry.receipt.message;
  if (entry.status === "dead-letter") {
    return entry.lastError ?? "The join command expired before it could be confirmed.";
  }
  return "The join command could not be verified safely.";
}

export const Route = createFileRoute("/match/$gameId")({
  params: { parse: (raw) => MatchParamsSchema.parse(raw) },
  head: ({ params }) => ({
    links: buildSeoLinks({ path: `/match/${params.gameId}` }),
  }),
  component: MatchQueue,
});

function MatchQueue() {
  const { gameId } = Route.useParams();
  const navigate = useNavigate({ from: "/match/$gameId" });
  const pointer = useAtomValue(activeSessionPointerAtom);
  const currentPlayer = useAtomValue(currentPlayerSessionAtom);
  const activeGame = useAtomValue(activeGameAtom);
  const pendingGames = useAtomValue(openPendingGamesAtom);
  const participants = useAtomValue(participantsAtom);
  const now = useAtomValue(uiClockEpochMillisecondsAtom);
  const [feedback, setFeedback] = useState<string>();
  const [audienceFallbackRevision, setAudienceFallbackRevision] = useState<Revision | null>(null);
  const [joinRetryToken, setJoinRetryToken] = useState(0);
  const [joinIsSettling, setJoinIsSettling] = useState(false);
  const [isJoiningAudience, startJoiningAudience] = useTransition();
  const [isLeaving, startLeaving] = useTransition();
  const audienceAbortController = useRef<AbortController | null>(null);
  const pointerGameId = pointer?.gameId ?? null;
  const playerSessionId = pointer?.playerSessionId ?? null;
  const discoveredGame = pendingGames.find((game) => game.id === gameId) ?? null;
  const game = activeGame?.id === gameId ? activeGame : discoveredGame;
  const gameParticipants = activeGame?.id === gameId ? participants : [];
  const pendingGame = game?.status === "pending" ? game : null;
  const inviteUrl = new URL(`match/${gameId}`, env.VITE_SITE_URL).toString();
  const playerLabel =
    currentPlayer?.displayName ??
    (playerSessionId === null ? "PLAYER.-----" : defaultPlayerDisplayName(playerSessionId));
  const hasConfirmedLobbySession =
    currentPlayer?.id === playerSessionId && currentPlayer.state === "lobby";
  const hasConfirmedGameMembership =
    currentPlayer?.id === playerSessionId &&
    currentPlayer.state === "game" &&
    currentPlayer.currentGameId === gameId;
  const membershipFeedback =
    pointerGameId !== null && pointerGameId !== gameId
      ? "Leaving your current match before joining this one..."
      : undefined;
  const sessionFeedback =
    playerSessionId === null || currentPlayer?.id !== playerSessionId
      ? "Preparing your player session..."
      : undefined;
  const visibleFeedback =
    hasConfirmedGameMembership &&
    (feedback === "Joining the match queue..." || feedback === "Joining the match audience...")
      ? undefined
      : feedback;

  // oxlint-disable-next-line react-doctor/no-set-state-after-await-in-effect -- Every post-await write is gated by `cancelled`; retry callbacks start a fresh guarded invocation.
  useEffect(() => {
    // A rejected audience race increments this token to restart exact discovery.
    void joinRetryToken;
    if (playerSessionId === null || pointerGameId === gameId) return;
    let cancelled = false;
    const commandAbortController = new AbortController();
    let retryTimer: number | undefined;
    let retries = 0;

    const discoverAndJoin = async () => {
      try {
        retries += 1;
        if (retries > INVITE_RETRY_LIMIT) {
          setJoinIsSettling(false);
          setFeedback("This match invite is unavailable or has expired.");
          return;
        }
        await ensureLobbyPlayerSession();
        if (cancelled) return;
        const inviteGame = await discoverInvitedGame(gameId);
        if (cancelled) return;
        if (inviteGame === null) {
          retryTimer = window.setTimeout(discoverAndJoin, INVITE_RETRY_DELAY_MS);
          return;
        }
        if (inviteGame.status !== "pending") {
          setJoinIsSettling(false);
          setFeedback("This match has already started.");
          return;
        }
        if (inviteGame.pendingEndsAt.epochMilliseconds <= Date.now()) {
          setJoinIsSettling(false);
          setFeedback("This match invite has expired.");
          return;
        }
        if (inviteGame.createdBySessionId === playerSessionId) {
          setJoinIsSettling(false);
          setFeedback("Your match is ready. Share the invite to fill the queue.");
          return;
        }
        if (inviteGame.participantCount >= MAX_GAME_PARTICIPANTS) {
          setJoinIsSettling(false);
          setFeedback("This match queue is full.");
          return;
        }
        if (inviteGame.rightPerformerSessionId === playerSessionId) {
          setFeedback("Joining the match queue...");
          return;
        }
        if (inviteGame.rightPerformerSessionId !== null) {
          setJoinIsSettling(false);
          setAudienceFallbackRevision(inviteGame.revision);
          setFeedback("The performer slot is filled. Join the audience instead?");
          return;
        }
        setJoinIsSettling(true);
        const command = await submitGameCommandIntent({
          kind: "join-as-performer",
          gameId,
          expectedGameRevision: inviteGame.revision,
        });
        if (cancelled) return;
        setFeedback("Joining the match queue...");
        const settlement = await waitForGameCommandSettlement(
          command,
          commandAbortController.signal,
        );
        if (cancelled) return;
        if (settlement.status === "acknowledged") return;
        setJoinIsSettling(false);
        setFeedback(terminalCommandMessage(settlement));
        if (settlement.status === "rejected") {
          retryTimer = window.setTimeout(discoverAndJoin, INVITE_RETRY_DELAY_MS);
        }
      } catch (error) {
        if (!cancelled && (!(error instanceof Error) || error.name !== "AbortError")) {
          setJoinIsSettling(false);
          setFeedback(error instanceof Error ? error.message : "Unable to join this match.");
          if (retries < INVITE_RETRY_LIMIT) {
            retryTimer = window.setTimeout(discoverAndJoin, INVITE_RETRY_DELAY_MS);
          }
        }
      }
    };

    void discoverAndJoin();
    return () => {
      cancelled = true;
      commandAbortController.abort();
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [gameId, joinRetryToken, playerSessionId, pointerGameId]);

  useBlocker({
    disabled: !hasConfirmedGameMembership,
    enableBeforeUnload: false,
    shouldBlockFn: async ({ current, next }) => {
      if (current.pathname === next.pathname) return false;
      try {
        await queueCurrentGameLeave(gameId);
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : "Unable to queue the match leave.");
        return true;
      }
      return false;
    },
  });

  useEffect(() => {
    const leaveBeforeDocumentExit = () => {
      void queueCurrentGameLeave(gameId).catch((error) => {
        console.error("match-route: pagehide leave could not be queued", error);
      });
    };
    window.addEventListener("pagehide", leaveBeforeDocumentExit);
    return () => window.removeEventListener("pagehide", leaveBeforeDocumentExit);
  }, [gameId]);

  useEffect(
    () => () => {
      audienceAbortController.current?.abort();
    },
    [],
  );

  const joinAudience = () => {
    if (!hasConfirmedLobbySession || audienceFallbackRevision === null) return;
    startJoiningAudience(async () => {
      audienceAbortController.current?.abort();
      const commandAbortController = new AbortController();
      audienceAbortController.current = commandAbortController;
      setJoinIsSettling(true);
      try {
        const performerOffer = await submitGameCommandIntent({
          kind: "join-as-performer",
          gameId,
          expectedGameRevision: audienceFallbackRevision,
        });
        const audienceCommand = await submitGameCommandIntent({
          kind: "join-as-audience",
          gameId,
          expectedGameRevision: audienceFallbackRevision,
          audienceOfferCommandId: performerOffer.commandId,
        });
        setAudienceFallbackRevision(null);
        setFeedback("Joining the match audience...");
        const settlement = await waitForGameCommandSettlement(
          audienceCommand,
          commandAbortController.signal,
        );
        if (settlement.status !== "acknowledged") {
          setJoinIsSettling(false);
          const latest = await discoverInvitedGame(gameId);
          if (
            settlement.status === "rejected" &&
            latest?.status === "pending" &&
            latest.pendingEndsAt.epochMilliseconds > Date.now() &&
            latest.participantCount < MAX_GAME_PARTICIPANTS
          ) {
            if (latest.rightPerformerSessionId === null) {
              setJoinRetryToken((value) => value + 1);
            } else {
              setAudienceFallbackRevision(latest.revision);
            }
          }
          setFeedback(terminalCommandMessage(settlement));
        }
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "AbortError") {
          setJoinIsSettling(false);
          setFeedback(error instanceof Error ? error.message : "Unable to join the audience.");
        }
      }
      if (audienceAbortController.current === commandAbortController) {
        audienceAbortController.current = null;
      }
    });
  };

  const leave = () => {
    startLeaving(async () => {
      try {
        await ensureLobbyPlayerSession();
        await navigate({ to: "/" });
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : "Unable to leave this match.");
      }
    });
  };

  return (
    <MatchQueuePage
      navigation={{
        logo: { href: "/", name: env.VITE_GAME_TITLE.toUpperCase() },
        center: { kind: "invite", label: inviteLabel(inviteUrl), copyValue: inviteUrl },
        avatar: { href: "/?view=profile", label: playerLabel },
      }}
      titleLines={["MATCH", "QUEUE"]}
      description="Players can join while the host gets the match ready"
      status={{
        secondsElapsed: elapsedQueueSeconds(game?.createdAt.epochMilliseconds ?? null, now),
        state:
          pendingGame === null ||
          (now !== null && now >= pendingGame.pendingEndsAt.epochMilliseconds)
            ? "closed"
            : "waiting",
      }}
      leaveAction={{
        kind: "button",
        label: isLeaving ? "Leaving..." : "Leave",
        variant: "secondary",
        onClick: leave,
        disabled: isLeaving || (joinIsSettling && !hasConfirmedGameMembership),
        busy: isLeaving,
      }}
      audienceAction={
        hasConfirmedLobbySession && audienceFallbackRevision !== null
          ? {
              kind: "button",
              label: isJoiningAudience ? "JOINING..." : "JOIN AS SPECTATOR",
              variant: "primary",
              onClick: joinAudience,
              disabled: isJoiningAudience,
              busy: isJoiningAudience,
            }
          : undefined
      }
      players={{
        id: "players",
        label: "Players in this match",
        slots: participantSlots(gameParticipants),
      }}
      feedback={visibleFeedback ?? membershipFeedback ?? sessionFeedback}
    />
  );
}
