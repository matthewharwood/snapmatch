import type { MouseEventHandler } from "react";
import * as z from "zod";

export const ActionButtonVariantSchema = z.enum(["primary", "secondary"]);
export type ActionButtonVariant = z.infer<typeof ActionButtonVariantSchema>;

const ActionButtonBaseShape = {
  label: z.string().min(1),
  variant: ActionButtonVariantSchema,
} as const;

export const ActionButtonLinkPropsSchema = z.strictObject({
  ...ActionButtonBaseShape,
  kind: z.literal("link"),
  href: z.string().min(1),
});

export const ActionButtonControlPropsSchema = z.strictObject({
  ...ActionButtonBaseShape,
  kind: z.literal("button"),
  onClick: z.custom<MouseEventHandler<HTMLButtonElement>>(),
  disabled: z.boolean().optional(),
  busy: z.boolean().optional(),
});

export const ActionButtonPropsSchema = z.discriminatedUnion("kind", [
  ActionButtonLinkPropsSchema,
  ActionButtonControlPropsSchema,
]);
export type ActionButtonProps = z.infer<typeof ActionButtonPropsSchema>;
