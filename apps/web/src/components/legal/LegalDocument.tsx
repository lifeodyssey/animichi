import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useDict } from "../../i18n/LocaleProvider";
import { MainContent } from "../../lib/MainContent";
import { LegalProse } from "./LegalProse";

const TITLE_ID = "legal-title";
const BACK_LINK = "inline-block font-extrabold text-primary-strong no-underline hover:underline hover:underline-offset-[3px] focus-visible:underline focus-visible:underline-offset-[3px]";

interface LegalSectionProps {
  readonly heading: string;
  readonly body: string;
}

interface LegalHeaderProps {
  readonly title: string;
  readonly updated: string;
  readonly version?: string;
  readonly intro: string;
}

interface LegalDocumentProps extends LegalHeaderProps {
  readonly children: ReactNode;
}

export function LegalSection({ heading, body }: LegalSectionProps) {
  return <section className="border-t border-border pt-6"><h2 className="mb-2 text-[1.2rem] text-fg">{heading}</h2><LegalProse text={body} /></section>;
}

export function LegalSections({ children }: { readonly children: ReactNode }) {
  return <div className="grid gap-6.5">{children}</div>;
}

function BackHome() {
  const label = useDict().legal.back_home;
  return <nav className="mb-10.5 flex items-center justify-between gap-4" aria-label={label}><Link className={BACK_LINK} to="/">← {label}</Link></nav>;
}

function LegalVersion({ version }: { readonly version: string }) {
  return <p className="text-[0.9rem] font-extrabold leading-[1.8] text-muted-fg">{version}</p>;
}

function LegalHeader({ title, updated, version, intro }: LegalHeaderProps) {
  return <header className="mb-9 grid gap-3.5"><p className="eyebrow">Animichi</p><h1 className="font-display text-[clamp(2.3rem,6vw,4.2rem)] leading-[1.1]" id={TITLE_ID}>{title}</h1><p className="leading-[1.8] text-muted-fg">{updated}</p>{version === undefined ? null : <LegalVersion version={version} />}<p className="max-w-3xl text-[1.08rem] leading-[1.8] text-muted-fg">{intro}</p></header>;
}

/** The page the privacy policy and the terms of service are both set on. */
export function LegalDocument({ children, ...header }: LegalDocumentProps) {
  return <div className="mx-auto w-[min(860px,calc(100%_-_32px))] pt-8 pb-18">
    <BackHome />
    <MainContent className="mx-auto" aria-labelledby={TITLE_ID}>
      <LegalHeader {...header} />
      {children}
    </MainContent>
  </div>;
}
