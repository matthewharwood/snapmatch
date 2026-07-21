import { type Game, GameIdSchema, MAX_GAME_PARTICIPANTS } from "@snapmatch/schemas";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import { useState, useTransition } from "react";

import { HealthCard } from "~/components/health-card";
import { LandingPage } from "~/components/landing-page";
import type { RhombusSlotProps } from "~/components/rhombus-links/schema";
import { env } from "~/env";
import { buildSeoLinks } from "~/lib/seo";
import {
  activeSessionPointerAtom,
  activeWorldAtom,
  currentPlayerSessionAtom,
  openPendingGamesAtom,
} from "~/state/atoms";
import { submitGameCommandIntent } from "~/state/remote/remote-sync-host";
import { defaultPlayerDisplayName } from "~/state/remote/snapmatch-session-runtime";

const GAME_SLOT_COUNT = 8;

function openGameSlots(games: readonly Game[]): RhombusSlotProps[] {
  return Array.from({ length: GAME_SLOT_COUNT }, (_, index) => {
    const game = games[index];
    if (game === undefined) {
      return {
        id: `empty-game-${index + 1}`,
        kind: "placeholder",
        state: "empty",
        accessibleLabel: `No active game in slot ${index + 1}`,
      };
    }
    if (game.participantCount >= MAX_GAME_PARTICIPANTS) {
      return {
        id: game.id,
        kind: "placeholder",
        state: "occupied",
        accessibleLabel: `Active game ${game.id} is full`,
      };
    }
    return {
      id: game.id,
      kind: "link",
      href: `/match/${game.id}`,
      accessibleLabel: `Join active game ${game.id}`,
    };
  });
}

export const Route = createFileRoute("/")({
  head: () => ({ links: buildSeoLinks({ path: "/" }) }),
  component: Home,
});

function Home() {
  const navigate = useNavigate({ from: "/" });
  const pointer = useAtomValue(activeSessionPointerAtom);
  const player = useAtomValue(currentPlayerSessionAtom);
  const world = useAtomValue(activeWorldAtom);
  const games = useAtomValue(openPendingGamesAtom);
  const [feedback, setFeedback] = useState<string>();
  const [isPending, startTransition] = useTransition();
  const playerLabel =
    player?.displayName ??
    (pointer === null ? "PLAYER.-----" : defaultPlayerDisplayName(pointer.playerSessionId));

  const createGame = () => {
    if (
      pointer === null ||
      pointer.gameId !== null ||
      player?.id !== pointer.playerSessionId ||
      player.state !== "lobby"
    ) {
      setFeedback("Preparing your player session. Try again in a moment.");
      return;
    }
    setFeedback(undefined);
    startTransition(async () => {
      try {
        const command = await submitGameCommandIntent({
          kind: "create-game",
          catalogVersion: world?.publishedCatalogVersion ?? 1,
        });
        await navigate({
          to: "/match/$gameId",
          params: { gameId: GameIdSchema.parse(command.gameId) },
        });
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : "Unable to create the match.");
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
            label: isPending ? "CREATING..." : "JOIN THE FIGHT",
            variant: "primary",
            onClick: createGame,
            disabled: isPending,
            busy: isPending,
          },
          secondaryAction: {
            kind: "button",
            label: "Create Room",
            variant: "secondary",
            onClick: createGame,
            disabled: isPending,
          },
          feedback,
        }}
        games={{
          id: "games",
          label: "Active games available to join",
          slots: openGameSlots(games.slice(0, GAME_SLOT_COUNT)),
        }}
      />
      <div hidden>
        <HealthCard />
      </div>
    </>
  );
}
