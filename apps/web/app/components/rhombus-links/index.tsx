import { defineComponent } from "~/lib/define-component";

import { RhombusLinksPropsSchema, type RhombusSlotProps, RhombusSlotPropsSchema } from "./schema";

const slotClasses =
  "block aspect-[3/5] w-full overflow-hidden skew-y-[14deg] border-[3px] border-black bg-white text-black focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-black";

const interactiveSlotClasses = `${slotClasses} cursor-pointer transition-colors hover:bg-black hover:text-white focus-visible:bg-black focus-visible:text-white disabled:cursor-wait disabled:opacity-45`;

function slotContent(props: Pick<RhombusSlotProps, "accessibleLabel" | "content">) {
  if (props.content === undefined) {
    return <span className="sr-only">{props.accessibleLabel}</span>;
  }
  return (
    <>
      <span className="sr-only">{props.accessibleLabel}</span>
      <span
        aria-hidden="true"
        className="pointer-events-none flex h-full -skew-y-[14deg] flex-col items-center justify-center gap-1 px-1 text-center font-display"
      >
        <span className="max-w-full text-[clamp(0.48rem,0.58vw,0.55rem)] leading-tight font-semibold tracking-[-0.045em] break-words">
          {props.content.title}
        </span>
        {props.content.detail ? (
          <span className="text-[clamp(0.45rem,0.58vw,0.6rem)] leading-none tracking-[0.08em] uppercase">
            {props.content.detail}
          </span>
        ) : null}
      </span>
    </>
  );
}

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
          {slotContent(props)}
        </span>
      );
    }
    return (
      <a aria-label={props.accessibleLabel} className={interactiveSlotClasses} href={props.href}>
        {slotContent(props)}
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
        {slotContent(props)}
      </button>
    );
  }
  return (
    <span
      aria-label={props.accessibleLabel}
      className={slotClasses}
      data-state={props.state}
      role="img"
    >
      {slotContent(props)}
    </span>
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
