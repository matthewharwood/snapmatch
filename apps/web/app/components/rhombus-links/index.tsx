import { defineComponent } from "~/lib/define-component";

import { RhombusLinksPropsSchema, RhombusSlotPropsSchema } from "./schema";

const slotClasses =
  "block aspect-[3/5] w-full skew-y-[14deg] border-[3px] border-black bg-white focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-black";

export const RhombusSlot = defineComponent(RhombusSlotPropsSchema, (props) =>
  props.kind === "link" ? (
    <a
      aria-label={props.accessibleLabel}
      className={`${slotClasses} transition-colors hover:bg-black focus-visible:bg-black`}
      href={props.href}
    >
      <span className="sr-only">{props.accessibleLabel}</span>
    </a>
  ) : (
    <span
      aria-label={props.accessibleLabel}
      className={slotClasses}
      data-state={props.state}
      role="img"
    />
  ),
);

export const RhombusLinks = defineComponent(RhombusLinksPropsSchema, (props) => (
  <section
    aria-label={props.label}
    className="flex items-center justify-center px-[clamp(2.25rem,5vw,5rem)] py-[clamp(3rem,7svh,6rem)]"
    id={props.id}
  >
    <ul className="grid w-full max-w-[16rem] grid-cols-2 gap-x-[clamp(1rem,2vw,2rem)] gap-y-[clamp(1rem,2svh,2rem)] xl:max-w-[18rem]">
      {props.slots.map((slot) => (
        <li key={slot.id}>
          <RhombusSlot {...slot} />
        </li>
      ))}
    </ul>
  </section>
));
