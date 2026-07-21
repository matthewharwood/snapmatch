import { ActionButton } from "~/components/action-button";
import { Typography } from "~/components/typography";
import { defineComponent } from "~/lib/define-component";

import { LandingHeroPropsSchema } from "./schema";

export const LandingHero = defineComponent(LandingHeroPropsSchema, (props) => (
  <section
    aria-labelledby="landing-hero-title"
    className="px-[clamp(1.25rem,2vw,2.375rem)] pt-[clamp(4rem,8.5svh,6rem)]"
    id="hero"
  >
    <Typography as="h1" id="landing-hero-title" variant="display">
      {props.titleLines.map((line) => (
        <span className="block" key={line}>
          {line}
        </span>
      ))}
    </Typography>
    <Typography as="p" variant="body" className="mt-7 max-w-4xl">
      {props.description}
    </Typography>
    <div className="mt-10 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:gap-8 xl:mt-12 xl:gap-10">
      <ActionButton {...props.primaryAction} variant="primary" />
      <ActionButton {...props.secondaryAction} variant="secondary" />
    </div>
  </section>
));
