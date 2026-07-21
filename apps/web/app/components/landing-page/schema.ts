import * as z from "zod";

import { LandingHeroPropsSchema } from "~/components/landing-hero/schema";
import { LandingNavPropsSchema } from "~/components/landing-nav/schema";
import { RhombusLinksPropsSchema } from "~/components/rhombus-links/schema";

export const LandingPagePropsSchema = z.object({
  navigation: LandingNavPropsSchema,
  hero: LandingHeroPropsSchema,
  games: RhombusLinksPropsSchema,
});
export type LandingPageProps = z.infer<typeof LandingPagePropsSchema>;
