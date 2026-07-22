import { Hourglass } from "lucide-react";

import { Typography } from "~/components/typography";
import { defineComponent } from "~/lib/define-component";

import { QueueStatusPropsSchema } from "./schema";

export const QueueStatus = defineComponent(QueueStatusPropsSchema, (props) => (
  <output
    aria-live="polite"
    className="inline-flex min-h-16 w-full items-center justify-center gap-4 border-[3px] border-black px-10 sm:min-h-20 sm:w-auto sm:px-12"
  >
    <Hourglass aria-hidden="true" className="size-8" strokeWidth={1.75} />
    <Typography as="span" variant="button">
      {props.secondsRemaining}s - PENDING
    </Typography>
  </output>
));
