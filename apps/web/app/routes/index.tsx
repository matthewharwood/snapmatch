import { createFileRoute } from "@tanstack/react-router";

import { HealthCard } from "~/components/health-card";
import { LandingPage } from "~/components/landing-page";
import type { LandingPageProps } from "~/components/landing-page/schema";
import { env } from "~/env";
import { buildSeoLinks } from "~/lib/seo";

const landingPageProps = {
  navigation: {
    logo: { href: "/", name: env.VITE_GAME_TITLE.toUpperCase() },
    items: [
      { href: "#hero", label: "HERO" },
      { href: "/?view=leaderboard", label: "LEADERBOARD" },
      { href: "/?view=events", label: "EVENTS" },
      { href: "/?view=shop", label: "SHOP" },
    ],
    avatar: { href: "/?view=profile", label: "PLAYER.12345" },
  },
  hero: {
    titleLines: ["SNAP", "MATCH"],
    description: "A Social performance battle where you roast and vote",
    primaryAction: { href: "/?mode=join", label: "JOIN THE FIGHT" },
    secondaryAction: { href: "/?mode=create-room", label: "Create Room" },
  },
  rooms: {
    id: "rooms",
    label: "Open rooms",
    links: [
      {
        id: "room-one",
        href: "/?room=1",
        accessibleLabel: "Spectate or join room one",
        leadingLabel: "SPECTATE",
        trailingLabel: "JOIN",
      },
      {
        id: "room-two",
        href: "/?room=2",
        accessibleLabel: "Open room two",
      },
      {
        id: "room-three",
        href: "/?room=3",
        accessibleLabel: "Open room three",
      },
      {
        id: "room-four",
        href: "/?room=4",
        accessibleLabel: "Open room four",
      },
    ],
  },
} satisfies LandingPageProps;

export const Route = createFileRoute("/")({
  head: () => ({ links: buildSeoLinks({ path: "/" }) }),
  component: Home,
});

function Home() {
  return (
    <>
      <LandingPage {...landingPageProps} />
      <div hidden>
        <HealthCard />
      </div>
    </>
  );
}
