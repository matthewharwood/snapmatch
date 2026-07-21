import { LandingHero } from "~/components/landing-hero";
import { LandingNav } from "~/components/landing-nav";
import { RhombusLinks } from "~/components/rhombus-links";
import { defineComponent } from "~/lib/define-component";

import { LandingPagePropsSchema } from "./schema";

export const LandingPage = defineComponent(LandingPagePropsSchema, (props) => (
  <div className="flex min-h-svh flex-col bg-white font-display text-black">
    <LandingNav {...props.navigation} />
    <main className="mx-2 mb-2 flex flex-1 flex-col border-[3px] border-black sm:mx-3 sm:mb-3">
      <div className="grid flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(19rem,31vw)]">
        <LandingHero {...props.hero} />
        <RhombusLinks {...props.games} />
      </div>
    </main>
  </div>
));
