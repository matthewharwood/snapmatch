import type { Meta, StoryObj } from "@storybook/react-vite";

import { RhombusLinks } from ".";

const openGame = () => undefined;

const meta = {
  title: "Components/RhombusLinks",
  component: RhombusLinks,
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: {
    id: "rooms",
    label: "Open rooms",
    slots: [
      {
        id: "room-one",
        kind: "link",
        href: "#room-one",
        accessibleLabel: "Join open game one with 2 of 8 players, waiting 12 seconds",
        content: { title: "2 / 8", detail: "JOIN · 12s" },
      },
      {
        id: "room-two",
        kind: "link",
        href: "#room-two",
        accessibleLabel: "Join open game two with 7 of 8 players, waiting 43 seconds",
        content: { title: "7 / 8", detail: "JOIN · 43s" },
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
} satisfies Meta<typeof RhombusLinks>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
