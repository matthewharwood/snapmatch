import { defineComponent } from "~/lib/define-component";

import { TypographyPropsSchema, type TypographyVariant } from "./schema";

const variantClasses = {
  display:
    "font-display text-[clamp(4.25rem,9vw,10.25rem)] font-normal uppercase leading-[0.83] tracking-[0.015em]",
  brand:
    "font-display text-[clamp(1.15rem,1.45vw,1.5rem)] font-semibold uppercase leading-none tracking-[-0.045em]",
  nav: "font-display text-[clamp(0.875rem,1.4vw,1.5rem)] font-semibold uppercase leading-none tracking-[-0.035em]",
  body: "font-display text-[clamp(1.25rem,1.9vw,2rem)] font-semibold leading-[1.15] tracking-[-0.035em]",
  button:
    "font-display text-[clamp(1.125rem,1.9vw,2rem)] font-normal leading-none tracking-[-0.04em]",
  label:
    "font-display text-[clamp(0.75rem,0.95vw,1rem)] font-semibold uppercase leading-none tracking-[-0.025em]",
} satisfies Record<TypographyVariant, string>;

export const Typography = defineComponent(TypographyPropsSchema, (props) => {
  const Element = props.as ?? "span";
  const className = [variantClasses[props.variant], props.className].filter(Boolean).join(" ");

  return (
    <Element className={className} id={props.id}>
      {props.children}
    </Element>
  );
});
