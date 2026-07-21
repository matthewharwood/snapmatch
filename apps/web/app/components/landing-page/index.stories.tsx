import type { Meta, StoryObj } from "@storybook/react-vite";

import { LandingPage } from ".";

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
          accessibleLabel: "Join open game one",
        },
        {
          id: "room-two",
          kind: "link",
          href: "#room-two",
          accessibleLabel: "Join open game two",
        },
        {
          id: "room-three",
          kind: "placeholder",
          state: "empty",
          accessibleLabel: "No game in slot three",
        },
        {
          id: "room-four",
          kind: "placeholder",
          state: "empty",
          accessibleLabel: "No game in slot four",
        },
        {
          id: "room-five",
          kind: "placeholder",
          state: "empty",
          accessibleLabel: "No game in slot five",
        },
        {
          id: "room-six",
          kind: "placeholder",
          state: "empty",
          accessibleLabel: "No game in slot six",
        },
        {
          id: "room-seven",
          kind: "placeholder",
          state: "empty",
          accessibleLabel: "No game in slot seven",
        },
        {
          id: "room-eight",
          kind: "placeholder",
          state: "empty",
          accessibleLabel: "No game in slot eight",
        },
      ],
    },
  },
} satisfies Meta<typeof LandingPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
