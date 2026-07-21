import * as z from "zod";

export const ActionButtonVariantSchema = z.enum(["primary", "secondary"]);
export type ActionButtonVariant = z.infer<typeof ActionButtonVariantSchema>;

export const ActionButtonPropsSchema = z.object({
  href: z.string().min(1),
  label: z.string().min(1),
  variant: ActionButtonVariantSchema,
});
export type ActionButtonProps = z.infer<typeof ActionButtonPropsSchema>;
