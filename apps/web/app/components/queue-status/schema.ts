import * as z from "zod";

export const QueueStatusPropsSchema = z.strictObject({
  secondsRemaining: z.int().min(0).max(60),
});
export type QueueStatusProps = z.infer<typeof QueueStatusPropsSchema>;
