import { Typography } from "~/components/typography";
import { defineComponent } from "~/lib/define-component";

import {
  AvatarLinkPropsSchema,
  LandingNavPropsSchema,
  LogoPropsSchema,
  NavMenuItemPropsSchema,
  NavMenuPropsSchema,
} from "./schema";

export const Logo = defineComponent(LogoPropsSchema, (props) => (
  <a
    className="inline-flex min-w-0 items-center gap-3 focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-black"
    href={props.href}
  >
    <span aria-hidden="true" className="size-12 shrink-0 rounded-full bg-black xl:size-[4.25rem]" />
    <Typography as="span" variant="brand" className="truncate">
      {props.name}
    </Typography>
  </a>
));

export const NavMenuItem = defineComponent(NavMenuItemPropsSchema, (props) => (
  <li>
    <a
      className="block py-2 hover:underline focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-black"
      href={props.href}
    >
      <Typography as="span" variant="nav">
        {props.label}
      </Typography>
    </a>
  </li>
));

export const NavMenu = defineComponent(NavMenuPropsSchema, (props) => (
  <nav aria-label="Primary navigation">
    <ul className="flex items-center justify-center gap-x-[clamp(1rem,2.2vw,2.25rem)]">
      {props.items.map((item) => (
        <NavMenuItem key={item.label} {...item} />
      ))}
    </ul>
  </nav>
));

export const AvatarLink = defineComponent(AvatarLinkPropsSchema, (props) => (
  <a
    aria-label={`Edit player name for ${props.label}`}
    className="inline-flex items-center gap-3 focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-black"
    href={props.href}
  >
    <Typography as="span" variant="nav">
      {props.label}
    </Typography>
    <svg aria-hidden="true" className="size-5 xl:size-6" fill="none" viewBox="0 0 24 24">
      <path
        d="M13.5 6.5 17.5 10.5M4 20h4.25L19 9.25a2.83 2.83 0 0 0-4-4L4.5 15.75 4 20Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
      <path
        d="M12 4H5.5A1.5 1.5 0 0 0 4 5.5V12m8 8h6.5a1.5 1.5 0 0 0 1.5-1.5V12"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="2"
      />
    </svg>
  </a>
));

export const LandingNav = defineComponent(LandingNavPropsSchema, (props) => (
  <header className="grid min-h-24 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-3 pr-5 pl-3 xl:min-h-[7.25rem] xl:grid-cols-[1fr_auto_1fr] xl:gap-y-0">
    <div className="min-w-0 xl:justify-self-start">
      <Logo {...props.logo} />
    </div>
    <div className="justify-self-end xl:col-start-3 xl:row-start-1">
      <AvatarLink {...props.avatar} />
    </div>
    <div className="col-span-2 row-start-2 max-w-full overflow-x-auto px-2 xl:col-span-1 xl:col-start-2 xl:row-start-1 xl:overflow-visible xl:px-0">
      <NavMenu items={props.items} />
    </div>
  </header>
));
