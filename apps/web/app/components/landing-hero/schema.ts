import * as z from "zod";

import { ActionButtonPropsSchema } from "~/components/action-button/schema";

export const LandingHeroPropsSchema = z.object({
  titleLines: z
    .array(z.string().min(1))
    .min(1)
    .max(3)
    .refine((lines) => new Set(lines).size === lines.length, {
      message: "Hero title lines must be unique",
    }),
  description: z.string().min(1),
  primaryAction: ActionButtonPropsSchema,
  secondaryAction: ActionButtonPropsSchema,
  feedback: z.string().optional(),
});
export type LandingHeroProps = z.infer<typeof LandingHeroPropsSchema>;
