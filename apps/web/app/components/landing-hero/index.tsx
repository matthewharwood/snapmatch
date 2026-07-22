import { ActionButton } from "~/components/action-button";
import { Typography } from "~/components/typography";
import { defineComponent } from "~/lib/define-component";

import { LandingHeroPropsSchema } from "./schema";

export const LandingHero = defineComponent(LandingHeroPropsSchema, (props) => (
  <section
    aria-labelledby="landing-hero-title"
    className="flex min-h-0 flex-col justify-center px-[clamp(1.25rem,2vw,2.375rem)] py-[clamp(2rem,5svh,4.5rem)]"
    id="hero"
  >
    <Typography as="h1" id="landing-hero-title" variant="display">
      {props.titleLines.map((line) => (
        <span className="block" key={line}>
          {line}
        </span>
      ))}
    </Typography>
    <Typography as="p" variant="body" className="mt-4 max-w-4xl sm:mt-5">
      {props.description}
    </Typography>
    <div className="mt-6 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:gap-6 xl:mt-7 xl:gap-8">
      <ActionButton {...props.primaryAction} />
      <ActionButton {...props.secondaryAction} />
    </div>
    {props.feedback ? (
      <p aria-live="polite" className="mt-4 max-w-2xl text-base font-semibold" role="status">
        {props.feedback}
      </p>
    ) : null}
  </section>
));
