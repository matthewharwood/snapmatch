import type { Meta, StoryObj } from "@storybook/react-vite";

import { ActionButton } from ".";

const meta = {
  title: "Components/ActionButton",
  component: ActionButton,
  tags: ["autodocs"],
  parameters: { layout: "centered" },
  args: {
    kind: "link",
    href: "#action",
    label: "JOIN THE FIGHT",
    variant: "primary",
  },
} satisfies Meta<typeof ActionButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {
  args: {
    kind: "link",
    href: "#action",
    label: "JOIN THE FIGHT",
    variant: "primary",
  },
};

export const Secondary: Story = {
  args: {
    kind: "link",
    href: "#create",
    label: "Create Room",
    variant: "secondary",
  },
};

export const PendingControl: Story = {
  args: {
    kind: "button",
    label: "JOINING...",
    variant: "primary",
    onClick: () => undefined,
    disabled: true,
    busy: true,
  },
};
