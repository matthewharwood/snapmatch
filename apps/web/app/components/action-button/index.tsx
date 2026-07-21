import { Typography } from "~/components/typography";
import { defineComponent } from "~/lib/define-component";

import { ActionButtonPropsSchema, type ActionButtonVariant } from "./schema";

const variantClasses = {
  primary:
    "border-[3px] border-black px-[3.75rem] hover:bg-black hover:text-white focus-visible:bg-black focus-visible:text-white",
  secondary:
    "px-2 underline decoration-transparent underline-offset-8 hover:decoration-current focus-visible:decoration-current",
} satisfies Record<ActionButtonVariant, string>;

export const ActionButton = defineComponent(ActionButtonPropsSchema, (props) =>
  props.kind === "link" ? (
    <a
      className={`inline-flex min-h-16 w-full items-center justify-center transition-colors focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-black sm:min-h-[5.625rem] sm:w-auto xl:min-h-[7.25rem] ${variantClasses[props.variant]}`}
      href={props.href}
    >
      <Typography as="span" variant="button">
        {props.label}
      </Typography>
    </a>
  ) : (
    <button
      aria-busy={props.busy}
      className={`inline-flex min-h-16 w-full items-center justify-center transition-colors focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-black disabled:cursor-wait disabled:opacity-50 sm:min-h-[5.625rem] sm:w-auto xl:min-h-[7.25rem] ${variantClasses[props.variant]}`}
      disabled={props.disabled}
      onClick={props.onClick}
      type="button"
    >
      <Typography as="span" variant="button">
        {props.label}
      </Typography>
    </button>
  ),
);
