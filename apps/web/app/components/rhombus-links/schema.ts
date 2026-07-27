import type { MouseEventHandler } from "react";
import * as z from "zod";

const RhombusSlotBaseShape = {
  id: z.string().min(1),
  accessibleLabel: z.string().min(1),
  content: z
    .strictObject({
      title: z.string().min(1).max(64),
      detail: z.string().min(1).max(32).optional(),
    })
    .optional(),
} as const;

export const RhombusLinkPropsSchema = z.strictObject({
  ...RhombusSlotBaseShape,
  kind: z.literal("link"),
  href: z.string().min(1),
  disabled: z.boolean().optional(),
  busy: z.boolean().optional(),
});

export const RhombusButtonPropsSchema = z.strictObject({
  ...RhombusSlotBaseShape,
  kind: z.literal("button"),
  onClick: z.custom<MouseEventHandler<HTMLButtonElement>>(),
  disabled: z.boolean().optional(),
  busy: z.boolean().optional(),
});

export const RhombusPlaceholderPropsSchema = z.strictObject({
  ...RhombusSlotBaseShape,
  kind: z.literal("placeholder"),
  state: z.enum(["empty", "occupied"]),
});

export const RhombusSlotPropsSchema = z.discriminatedUnion("kind", [
  RhombusLinkPropsSchema,
  RhombusButtonPropsSchema,
  RhombusPlaceholderPropsSchema,
]);
export type RhombusSlotProps = z.infer<typeof RhombusSlotPropsSchema>;

export const RhombusLinksPropsSchema = z.object({
  id: z.string().min(1).optional(),
  label: z.string().min(1),
  slots: z
    .array(RhombusSlotPropsSchema)
    .length(8)
    .refine((slots) => new Set(slots.map((slot) => slot.id)).size === slots.length, {
      message: "Rhombus slot ids must be unique",
    }),
});
export type RhombusLinksProps = z.infer<typeof RhombusLinksPropsSchema>;
