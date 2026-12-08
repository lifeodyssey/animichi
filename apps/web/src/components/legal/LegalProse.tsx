import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useDict } from "../../i18n/LocaleProvider";

/** The one place the support address is written; the dictionaries say `{email}`. */
const SUPPORT_EMAIL = "support@animichi.com";
const LEGAL_LINK = "font-extrabold text-primary-strong underline underline-offset-[3px]";

export function SupportEmailLink() {
  return <a className={LEGAL_LINK} href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>;
}

function PrivacyPolicyLink() {
  return <Link className={LEGAL_LINK} to="/privacy">{useDict().privacy.title}</Link>;
}

/** The links legal copy may name in the middle of a sentence. */
const PLACEHOLDER_LINKS: Readonly<Record<string, ReactNode>> = {
  "{email}": <SupportEmailLink key="email" />,
  "{privacy}": <PrivacyPolicyLink key="privacy" />,
};

/** A paragraph of legal copy, with each placeholder in it turned into its link. */
export function LegalProse({ text }: { readonly text: string }) {
  const parts = text.split(/(\{\w+\})/u).map((part) => PLACEHOLDER_LINKS[part] ?? part);
  return <p className="leading-[1.8] text-muted-fg">{parts}</p>;
}
