import * as z from "zod";

import { ActionButtonPropsSchema } from "~/components/action-button/schema";
import { LandingNavPropsSchema } from "~/components/landing-nav/schema";
import { QueueStatusPropsSchema } from "~/components/queue-status/schema";
import { RhombusLinksPropsSchema } from "~/components/rhombus-links/schema";

export const MatchQueuePagePropsSchema = z.strictObject({
  navigation: LandingNavPropsSchema,
  titleLines: z.array(z.string().min(1)).length(2),
  description: z.string().min(1),
  status: QueueStatusPropsSchema,
  leaveAction: ActionButtonPropsSchema,
  audienceAction: ActionButtonPropsSchema.optional(),
  players: RhombusLinksPropsSchema,
  feedback: z.string().optional(),
});
export type MatchQueuePageProps = z.infer<typeof MatchQueuePagePropsSchema>;
