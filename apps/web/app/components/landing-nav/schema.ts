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

export const AvatarLinkPropsSchema = z.object({
  href: z.string().min(1),
  label: z.string().min(1),
});
export type AvatarLinkProps = z.infer<typeof AvatarLinkPropsSchema>;

export const LandingNavPropsSchema = z.object({
  logo: LogoPropsSchema,
  items: z.array(NavMenuItemPropsSchema).min(1),
  avatar: AvatarLinkPropsSchema,
});
export type LandingNavProps = z.infer<typeof LandingNavPropsSchema>;
