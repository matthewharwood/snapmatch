import * as z from "zod";

export const RhombusLinkPropsSchema = z.object({
  id: z.string().min(1),
  href: z.string().min(1),
  accessibleLabel: z.string().min(1),
  leadingLabel: z.string().min(1).optional(),
  trailingLabel: z.string().min(1).optional(),
});
export type RhombusLinkProps = z.infer<typeof RhombusLinkPropsSchema>;

export const RhombusLinksPropsSchema = z.object({
  id: z.string().min(1).optional(),
  label: z.string().min(1),
  links: z
    .array(RhombusLinkPropsSchema)
    .length(4)
    .refine((links) => new Set(links.map((link) => link.id)).size === links.length, {
      message: "Rhombus link ids must be unique",
    }),
});
export type RhombusLinksProps = z.infer<typeof RhombusLinksPropsSchema>;
