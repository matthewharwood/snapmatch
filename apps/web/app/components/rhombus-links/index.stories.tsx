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
} satisfies Meta<typeof RhombusLinks>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
