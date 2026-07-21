import { SquarePen } from "lucide-react";
import { useState } from "react";

import { Typography } from "~/components/typography";
import { defineComponent } from "~/lib/define-component";

import {
  AvatarLinkPropsSchema,
  InviteCenterPropsSchema,
  LandingNavPropsSchema,
  LogoPropsSchema,
  NavMenuItemPropsSchema,
  NavMenuPropsSchema,
} from "./schema";

const copyStatusMessages = {
  idle: "",
  copied: "Invite URL copied to the clipboard.",
  failed: "Invite URL could not be copied.",
} as const;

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
    <SquarePen aria-hidden="true" className="size-5 xl:size-6" strokeWidth={2.25} />
  </a>
));

export const InviteCenter = defineComponent(InviteCenterPropsSchema, (props) => {
  const [copyStatus, setCopyStatus] = useState<keyof typeof copyStatusMessages>("idle");
  const copyInvite = () => {
    if (navigator.clipboard === undefined) {
      setCopyStatus("failed");
      return;
    }
    void navigator.clipboard
      .writeText(props.copyValue)
      .then(() => setCopyStatus("copied"))
      .catch(() => setCopyStatus("failed"));
  };

  return (
    <button
      aria-label={`Copy invite URL: ${props.copyValue}`}
      className="block max-w-full cursor-copy truncate py-2 underline underline-offset-4 focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-black"
      onClick={copyInvite}
      title={props.copyValue}
      type="button"
    >
      <Typography as="span" variant="nav">
        {props.label}
      </Typography>
      <span aria-live="polite" className="sr-only" role="status">
        {copyStatusMessages[copyStatus]}
      </span>
    </button>
  );
});

export const LandingNav = defineComponent(LandingNavPropsSchema, (props) => (
  <header className="grid min-h-24 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-3 pr-5 pl-3 xl:min-h-[7.25rem] xl:grid-cols-[minmax(0,1fr)_minmax(18rem,2fr)_minmax(0,1fr)] xl:gap-y-0">
    <div className="min-w-0 xl:justify-self-start">
      <Logo {...props.logo} />
    </div>
    <div className="justify-self-end xl:col-start-3 xl:row-start-1">
      <AvatarLink {...props.avatar} />
    </div>
    <div className="col-span-2 row-start-2 max-w-full overflow-x-auto px-2 xl:col-span-1 xl:col-start-2 xl:row-start-1 xl:w-full xl:overflow-hidden xl:px-0">
      {props.center.kind === "menu" ? (
        <NavMenu items={props.center.items} />
      ) : (
        <InviteCenter {...props.center} />
      )}
    </div>
  </header>
));
