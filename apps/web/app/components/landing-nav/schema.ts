import * as z from "zod";

export const LogoPropsSchema = z.object({
  href: z.string().min(1),
  name: z.string().min(1),
});
export type LogoProps = z.infer<typeof LogoPropsSchema>;

export const NavMenuItemPropsSchema = z.object({
  href: z.string().min(1),
  label: z.string().min(1),
});
export type NavMenuItemProps = z.infer<typeof NavMenuItemPropsSchema>;

export const NavMenuPropsSchema = z.object({
  items: z.array(NavMenuItemPropsSchema).min(1),
});
export type NavMenuProps = z.infer<typeof NavMenuPropsSchema>;

export const NavMenuCenterPropsSchema = z.strictObject({
  ...NavMenuPropsSchema.shape,
  kind: z.literal("menu"),
});

export const InviteCenterPropsSchema = z.strictObject({
  kind: z.literal("invite"),
  label: z.string().min(1),
  copyValue: z.url(),
});

export const LandingNavCenterPropsSchema = z.discriminatedUnion("kind", [
  NavMenuCenterPropsSchema,
  InviteCenterPropsSchema,
]);
export type LandingNavCenterProps = z.infer<typeof LandingNavCenterPropsSchema>;

export const AvatarLinkPropsSchema = z.object({
  href: z.string().min(1),
  label: z.string().min(1),
});
export type AvatarLinkProps = z.infer<typeof AvatarLinkPropsSchema>;

export const LandingNavPropsSchema = z.object({
  logo: LogoPropsSchema,
  center: LandingNavCenterPropsSchema,
  avatar: AvatarLinkPropsSchema,
});
export type LandingNavProps = z.infer<typeof LandingNavPropsSchema>;
