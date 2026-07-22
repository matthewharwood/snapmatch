import { defineComponent } from "~/lib/define-component";

import { RhombusLinksPropsSchema, RhombusSlotPropsSchema } from "./schema";

const slotClasses =
  "block aspect-[3/5] w-full skew-y-[14deg] border-[3px] border-black bg-white focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-black";

const interactiveSlotClasses = `${slotClasses} cursor-pointer transition-colors hover:bg-black focus-visible:bg-black disabled:cursor-wait disabled:opacity-45`;

export const RhombusSlot = defineComponent(RhombusSlotPropsSchema, (props) => {
  if (props.kind === "link") {
    if (props.disabled) {
      return (
        <span
          aria-busy={props.busy}
          aria-label={props.accessibleLabel}
          className={`${slotClasses} cursor-wait opacity-45`}
          role="img"
        >
          <span className="sr-only">{props.accessibleLabel}</span>
        </span>
      );
    }
    return (
      <a aria-label={props.accessibleLabel} className={interactiveSlotClasses} href={props.href}>
        <span className="sr-only">{props.accessibleLabel}</span>
      </a>
    );
  }
  if (props.kind === "button") {
    return (
      <button
        aria-busy={props.busy}
        aria-label={props.accessibleLabel}
        className={interactiveSlotClasses}
        disabled={props.disabled}
        onClick={props.onClick}
        type="button"
      >
        <span className="sr-only">{props.accessibleLabel}</span>
      </button>
    );
  }
  return (
    <span
      aria-label={props.accessibleLabel}
      className={slotClasses}
      data-state={props.state}
      role="img"
    />
  );
});

export const RhombusLinks = defineComponent(RhombusLinksPropsSchema, (props) => (
  <section
    aria-label={props.label}
    className="flex min-h-0 items-center justify-center px-[clamp(1.5rem,4vw,4rem)] py-[clamp(1.25rem,3svh,3rem)]"
    id={props.id}
  >
    <ul className="grid w-full max-w-[10.5rem] grid-cols-2 gap-x-[clamp(0.75rem,1.4vw,1.25rem)] gap-y-[clamp(0.5rem,1svh,0.875rem)] 2xl:max-w-[11.5rem]">
      {props.slots.map((slot) => (
        <li key={slot.id}>
          <RhombusSlot {...slot} />
        </li>
      ))}
    </ul>
  </section>
));
