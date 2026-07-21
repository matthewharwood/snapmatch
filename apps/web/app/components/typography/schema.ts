import type { ReactNode } from "react";
import * as z from "zod";

export const TypographyElementSchema = z.enum(["h1", "h2", "p", "span"]);
export type TypographyElement = z.infer<typeof TypographyElementSchema>;

export const TypographyVariantSchema = z.enum([
  "display",
  "brand",
  "nav",
  "body",
  "button",
  "label",
]);
export type TypographyVariant = z.infer<typeof TypographyVariantSchema>;

export const TypographyPropsSchema = z.object({
  as: TypographyElementSchema.optional(),
  variant: TypographyVariantSchema,
  children: z.custom<ReactNode>(),
  className: z.string().optional(),
  id: z.string().min(1).optional(),
});
export type TypographyProps = z.infer<typeof TypographyPropsSchema>;
