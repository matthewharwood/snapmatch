import type { Meta, StoryObj } from "@storybook/react-vite";

import { LandingPage } from ".";

const openGame = () => undefined;

const meta = {
  title: "Pages/LandingPage",
  component: LandingPage,
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: {
    navigation: {
      logo: { href: "#home", name: "SNAPMATCH" },
      center: {
        kind: "menu",
        items: [
          { href: "#hero", label: "HERO" },
          { href: "#leaderboard", label: "LEADERBOARD" },
          { href: "#events", label: "EVENTS" },
          { href: "#shop", label: "SHOP" },
        ],
      },
      avatar: { href: "#profile", label: "PLAYER.12345" },
    },
    hero: {
      titleLines: ["SNAP", "MATCH"],
      description: "A Social performance battle where you roast and vote",
      primaryAction: {
        kind: "link",
        href: "#join",
        label: "JOIN THE FIGHT",
        variant: "primary",
      },
      secondaryAction: {
        kind: "link",
        href: "#create",
        label: "Create Room",
        variant: "secondary",
      },
    },
    games: {
      id: "rooms",
      label: "Open rooms",
      slots: [
        {
          id: "room-one",
          kind: "link",
          href: "#room-one",
          accessibleLabel: "Join open game one with 3 of 8 players, waiting 18 seconds",
          content: { title: "3 / 8", detail: "JOIN · 18s" },
        },
        {
          id: "room-two",
          kind: "placeholder",
          state: "occupied",
          accessibleLabel: "Open game two is full with 8 of 8 players, waiting 37 seconds",
          content: { title: "8 / 8", detail: "FULL · 37s" },
        },
        {
          id: "room-three",
          kind: "button",
          onClick: openGame,
          accessibleLabel: "Open and join game slot three",
          content: { title: "0 / 8", detail: "OPEN" },
        },
        {
          id: "room-four",
          kind: "button",
          onClick: openGame,
          accessibleLabel: "Open and join game slot four",
          content: { title: "0 / 8", detail: "OPEN" },
        },
        {
          id: "room-five",
          kind: "button",
          onClick: openGame,
          accessibleLabel: "Open and join game slot five",
          content: { title: "0 / 8", detail: "OPEN" },
        },
        {
          id: "room-six",
          kind: "button",
          onClick: openGame,
          accessibleLabel: "Open and join game slot six",
          content: { title: "0 / 8", detail: "OPEN" },
        },
        {
          id: "room-seven",
          kind: "button",
          onClick: openGame,
          accessibleLabel: "Open and join game slot seven",
          content: { title: "0 / 8", detail: "OPEN" },
        },
        {
          id: "room-eight",
          kind: "button",
          onClick: openGame,
          accessibleLabel: "Open and join game slot eight",
          content: { title: "0 / 8", detail: "OPEN" },
        },
      ],
    },
  },
} satisfies Meta<typeof LandingPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
