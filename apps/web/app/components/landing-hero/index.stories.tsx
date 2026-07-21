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
    primaryAction: { href: "#join", label: "JOIN THE FIGHT" },
    secondaryAction: { href: "#create", label: "Create Room" },
  },
} satisfies Meta<typeof LandingHero>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
