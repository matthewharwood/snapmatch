import { Typography } from "~/components/typography";
import { defineComponent } from "~/lib/define-component";

import { RhombusLinkPropsSchema, RhombusLinksPropsSchema } from "./schema";

export const RhombusLink = defineComponent(RhombusLinkPropsSchema, (props) => (
  <a
    aria-label={props.accessibleLabel}
    className="block aspect-[1.607] w-full -skew-x-[15deg] border-[3px] border-black bg-white transition-colors hover:bg-black hover:text-white focus-visible:bg-black focus-visible:text-white focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-black"
    href={props.href}
  >
    <span className="flex size-full skew-x-[15deg] items-end justify-center gap-8 px-5 pb-4">
      {props.leadingLabel ? (
        <Typography as="span" variant="label">
          {props.leadingLabel}
        </Typography>
      ) : null}
      {props.trailingLabel ? (
        <Typography as="span" variant="label">
          {props.trailingLabel}
        </Typography>
      ) : null}
    </span>
  </a>
));

export const RhombusLinks = defineComponent(RhombusLinksPropsSchema, (props) => (
  <section
    aria-label={props.label}
    className="mt-auto px-[clamp(1.5rem,4vw,4rem)] pt-16 pb-[clamp(2rem,11.5svh,8rem)]"
    id={props.id}
  >
    <ul className="mx-auto grid w-full max-w-[42rem] grid-cols-2 gap-x-[clamp(1rem,2.6vw,2.8125rem)] gap-y-6 xl:max-w-[76rem] xl:grid-cols-4">
      {props.links.map((link) => (
        <li key={link.id}>
          <RhombusLink {...link} />
        </li>
      ))}
    </ul>
  </section>
));
