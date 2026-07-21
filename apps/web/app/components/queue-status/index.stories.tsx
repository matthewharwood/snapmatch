import type { Meta, StoryObj } from "@storybook/react-vite";

import { QueueStatus } from ".";

const meta = {
  title: "Components/QueueStatus",
  component: QueueStatus,
  tags: ["autodocs"],
  parameters: { layout: "centered" },
  args: { secondsRemaining: 60 },
} satisfies Meta<typeof QueueStatus>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Pending: Story = {};

export const Expired: Story = {
  args: { secondsRemaining: 0 },
};
