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
      items: [
        { href: "#hero", label: "HERO" },
        { href: "#leaderboard", label: "LEADERBOARD" },
        { href: "#events", label: "EVENTS" },
        { href: "#shop", label: "SHOP" },
      ],
      avatar: { href: "#profile", label: "PLAYER.12345" },
    },
    hero: {
      titleLines: ["SNAP", "MATCH"],
      description: "A Social performance battle where you roast and vote",
      primaryAction: { href: "#join", label: "JOIN THE FIGHT" },
      secondaryAction: { href: "#create", label: "Create Room" },
    },
    rooms: {
      id: "rooms",
      label: "Open rooms",
      links: [
        {
          id: "room-one",
          href: "#room-one",
          accessibleLabel: "Spectate or join room one",
          leadingLabel: "SPECTATE",
          trailingLabel: "JOIN",
        },
        {
          id: "room-two",
          href: "#room-two",
          accessibleLabel: "Open room two",
        },
        {
          id: "room-three",
          href: "#room-three",
          accessibleLabel: "Open room three",
        },
        {
          id: "room-four",
          href: "#room-four",
          accessibleLabel: "Open room four",
        },
      ],
    },
  },
} satisfies Meta<typeof LandingPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
