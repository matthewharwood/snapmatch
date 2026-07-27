import type { Meta, StoryObj } from "@storybook/react-vite";

import { QueueStatus } from ".";

const meta = {
  title: "Components/QueueStatus",
  component: QueueStatus,
  tags: ["autodocs"],
  parameters: { layout: "centered" },
  args: { secondsElapsed: 0, state: "waiting" },
} satisfies Meta<typeof QueueStatus>;

export default meta;
type Story = StoryObj<typeof meta>;

export const FreshQueue: Story = {};

export const Waiting: Story = {
  args: { secondsElapsed: 42 },
};

export const Closed: Story = {
  args: { secondsElapsed: 78, state: "closed" },
};
