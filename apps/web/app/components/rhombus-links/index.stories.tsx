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
        kind: "button",
        onClick: openGame,
        accessibleLabel: "Open and join game slot three",
      },
      {
        id: "room-four",
        kind: "button",
        onClick: openGame,
        accessibleLabel: "Open and join game slot four",
      },
      {
        id: "room-five",
        kind: "button",
        onClick: openGame,
        accessibleLabel: "Open and join game slot five",
      },
      {
        id: "room-six",
        kind: "button",
        onClick: openGame,
        accessibleLabel: "Open and join game slot six",
      },
      {
        id: "room-seven",
        kind: "button",
        onClick: openGame,
        accessibleLabel: "Open and join game slot seven",
      },
      {
        id: "room-eight",
        kind: "button",
        onClick: openGame,
        accessibleLabel: "Open and join game slot eight",
      },
    ],
  },
} satisfies Meta<typeof RhombusLinks>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
