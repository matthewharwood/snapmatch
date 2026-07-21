import type { Meta, StoryObj } from "@storybook/react-vite";

import { RhombusLinks } from ".";

const meta = {
  title: "Components/RhombusLinks",
  component: RhombusLinks,
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: {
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
} satisfies Meta<typeof RhombusLinks>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
