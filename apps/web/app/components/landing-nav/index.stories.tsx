import type { Meta, StoryObj } from "@storybook/react-vite";

import { AvatarLink, LandingNav, Logo, NavMenu } from ".";

const navArgs = {
  logo: { href: "#home", name: "SNAPMATCH" },
  items: [
    { href: "#hero", label: "HERO" },
    { href: "#leaderboard", label: "LEADERBOARD" },
    { href: "#events", label: "EVENTS" },
    { href: "#shop", label: "SHOP" },
  ],
  avatar: { href: "#profile", label: "PLAYER.12345" },
};

const meta = {
  title: "Components/LandingNav",
  component: LandingNav,
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: navArgs,
} satisfies Meta<typeof LandingNav>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Complete: Story = {};

export const Brand: Story = {
  render: () => (
    <div className="p-6">
      <Logo {...navArgs.logo} />
    </div>
  ),
};

export const Menu: Story = {
  render: () => (
    <div className="p-6">
      <NavMenu items={navArgs.items} />
    </div>
  ),
};

export const Player: Story = {
  render: () => (
    <div className="p-6">
      <AvatarLink {...navArgs.avatar} />
    </div>
  ),
};
