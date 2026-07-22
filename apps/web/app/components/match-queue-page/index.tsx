import { ActionButton } from "~/components/action-button";
import { LandingNav } from "~/components/landing-nav";
import { QueueStatus } from "~/components/queue-status";
import { RhombusLinks } from "~/components/rhombus-links";
import { Typography } from "~/components/typography";
import { defineComponent } from "~/lib/define-component";

import { MatchQueuePagePropsSchema } from "./schema";

export const MatchQueuePage = defineComponent(MatchQueuePagePropsSchema, (props) => (
  <div className="flex min-h-svh flex-col bg-white font-display text-black lg:h-svh lg:overflow-hidden">
    <LandingNav {...props.navigation} />
    <main className="mx-2 mb-2 flex min-h-0 flex-1 flex-col border-[3px] border-black sm:mx-3 sm:mb-3 lg:overflow-hidden">
      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,27vw)]">
        <section
          aria-labelledby="match-queue-title"
          className="flex min-h-0 flex-col justify-center px-[clamp(1.25rem,2vw,2.375rem)] py-[clamp(2rem,5svh,4.5rem)]"
        >
          <Typography as="h1" id="match-queue-title" variant="display">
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
            <QueueStatus {...props.status} />
            <ActionButton {...props.leaveAction} />
          </div>
          {props.audienceAction ? (
            <div className="mt-5 flex items-center">
              <ActionButton {...props.audienceAction} />
            </div>
          ) : null}
          {props.feedback ? (
            <p aria-live="polite" className="mt-5 max-w-2xl text-base font-semibold" role="status">
              {props.feedback}
            </p>
          ) : null}
        </section>
        <RhombusLinks {...props.players} />
      </div>
    </main>
  </div>
));
