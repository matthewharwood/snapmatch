import * as z from "zod";

export const HealthCardPropsSchema = z.object({
  checkFirestore: z.boolean().optional(),
});
export type HealthCardProps = z.infer<typeof HealthCardPropsSchema>;
