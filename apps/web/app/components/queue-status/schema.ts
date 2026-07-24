import * as z from "zod";

export const QueueStatusPropsSchema = z.strictObject({
  secondsElapsed: z.int().min(0),
  state: z.enum(["waiting", "closed"]),
});
export type QueueStatusProps = z.infer<typeof QueueStatusPropsSchema>;
