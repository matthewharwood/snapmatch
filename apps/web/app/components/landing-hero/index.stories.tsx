import type { Meta, StoryObj } from "@storybook/react-vite";

import { LandingHero } from ".";

const meta = {
  title: "Components/LandingHero",
  component: LandingHero,
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: {
    titleLines: ["SNAP", "MATCH"],
    description: "A Social performance battle where you roast and vote",
    primaryAction: {
      kind: "link",
      href: "#join",
      label: "JOIN THE FIGHT",
      variant: "primary",
    },
    secondaryAction: {
      kind: "link",
      href: "#create",
      label: "Create Room",
      variant: "secondary",
    },
  },
} satisfies Meta<typeof LandingHero>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
