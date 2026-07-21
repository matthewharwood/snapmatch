import type { Meta, StoryObj } from "@storybook/react-vite";

import { Typography } from ".";

const meta = {
  title: "Foundations/Typography",
  component: Typography,
  tags: ["autodocs"],
  parameters: { layout: "padded" },
  args: {
    as: "p",
    variant: "body",
    children: "A Social performance battle where you roast and vote",
  },
} satisfies Meta<typeof Typography>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Body: Story = {};

export const Display: Story = {
  args: {
    as: "h1",
    variant: "display",
    children: "SNAP MATCH",
  },
};

export const Label: Story = {
  args: {
    as: "span",
    variant: "label",
    children: "Spectate",
  },
};
