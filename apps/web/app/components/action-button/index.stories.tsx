import type { Meta, StoryObj } from "@storybook/react-vite";

import { ActionButton } from ".";

const meta = {
  title: "Components/ActionButton",
  component: ActionButton,
  tags: ["autodocs"],
  parameters: { layout: "centered" },
  args: {
    href: "#action",
    label: "JOIN THE FIGHT",
    variant: "primary",
  },
} satisfies Meta<typeof ActionButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};

export const Secondary: Story = {
  args: {
    label: "Create Room",
    variant: "secondary",
  },
};
