import { Timer } from "lucide-react";

import { Typography } from "~/components/typography";
import { defineComponent } from "~/lib/define-component";

import { QueueStatusPropsSchema } from "./schema";

export const QueueStatus = defineComponent(QueueStatusPropsSchema, (props) => (
  <div className="inline-flex min-h-16 w-full items-center justify-center gap-4 border-[3px] border-black px-10 sm:min-h-20 sm:w-auto sm:px-12">
    <Timer aria-hidden="true" className="size-8" strokeWidth={1.75} />
    <Typography as="span" variant="button">
      {props.secondsElapsed}s - {props.state === "waiting" ? "WAITING" : "CLOSED"}
    </Typography>
    <span aria-live="polite" className="sr-only">
      {props.state === "waiting" ? "Queue is waiting for players." : "Queue admission is closed."}
    </span>
  </div>
));
