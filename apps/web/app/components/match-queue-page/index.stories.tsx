import type { Meta, StoryObj } from "@storybook/react-vite";

import { MatchQueuePage } from ".";

const meta = {
  title: "Pages/MatchQueuePage",
  component: MatchQueuePage,
  parameters: { layout: "fullscreen" },
  args: {
    navigation: {
      logo: { href: "#home", name: "SNAPMATCH" },
      center: {
        kind: "invite",
        label: "INVITE: SNAPMATCH-B9C4D.WEB.APP/MATCH/6FCE...",
        copyValue: "https://snapmatch-b9c4d.web.app/match/6fce8cf5-122f-4c7a-a567-36e9d5df0dd8",
      },
      avatar: { href: "#profile", label: "PLAYER.12345" },
    },
    titleLines: ["MATCH", "QUEUE"],
    description: "Wait for the Players to join and the match starts",
    status: { secondsRemaining: 60 },
    leaveAction: {
      kind: "button",
      label: "Leave",
      variant: "secondary",
      onClick: () => undefined,
    },
    players: {
      id: "players",
      label: "Players in this match",
      slots: [
        {
          id: "player-one",
          kind: "placeholder",
          state: "occupied",
          accessibleLabel: "Player one joined",
        },
        {
          id: "player-two",
          kind: "placeholder",
          state: "occupied",
          accessibleLabel: "Player two joined",
        },
        ...Array.from({ length: 6 }, (_, index) => ({
          id: `waiting-${index + 3}`,
          kind: "placeholder" as const,
          state: "empty" as const,
          accessibleLabel: `Waiting for player ${index + 3}`,
        })),
      ],
    },
  },
} satisfies Meta<typeof MatchQueuePage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Pending: Story = {};

export const AudienceFallback: Story = {
  args: {
    audienceAction: {
      kind: "button",
      label: "JOIN AS SPECTATOR",
      variant: "primary",
      onClick: () => undefined,
    },
    feedback: "The performer slot is filled. Join the audience instead?",
  },
};
