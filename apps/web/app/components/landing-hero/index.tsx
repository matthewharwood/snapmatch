import { ActionButton } from "~/components/action-button";
import { Typography } from "~/components/typography";
import { defineComponent } from "~/lib/define-component";

import { LandingHeroPropsSchema } from "./schema";

export const LandingHero = defineComponent(LandingHeroPropsSchema, (props) => (
  <section
    aria-labelledby="landing-hero-title"
    className="flex flex-col justify-start px-[clamp(1.25rem,2vw,2.375rem)] pt-[clamp(4rem,12svh,9rem)] pb-[clamp(3rem,8svh,7rem)]"
    id="hero"
  >
    <Typography as="h1" id="landing-hero-title" variant="display">
      {props.titleLines.map((line) => (
        <span className="block" key={line}>
          {line}
        </span>
      ))}
    </Typography>
    <Typography as="p" variant="body" className="mt-5 max-w-4xl sm:mt-7">
      {props.description}
    </Typography>
    <div className="mt-9 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:gap-8 xl:mt-8 xl:gap-10">
      <ActionButton {...props.primaryAction} />
      <ActionButton {...props.secondaryAction} />
    </div>
    {props.feedback ? (
      <p aria-live="polite" className="mt-5 max-w-2xl text-base font-semibold" role="status">
        {props.feedback}
      </p>
    ) : null}
  </section>
));
