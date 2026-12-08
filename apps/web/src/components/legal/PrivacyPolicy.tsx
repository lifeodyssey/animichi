import { useDict } from "../../i18n/LocaleProvider";
import type { Dict } from "../../i18n/dictionaries";
import { LegalDocument, LegalSection, LegalSections } from "./LegalDocument";
import { SupportEmailLink } from "./LegalProse";

type PrivacyCopy = Dict["privacy"];

function PrivacyCoreSections({ copy }: { copy: PrivacyCopy }) {
  return <LegalSections>
    <LegalSection heading={copy.account_heading} body={copy.account_body} />
    <LegalSection heading={copy.product_heading} body={copy.product_body} />
    <LegalSection heading={copy.browser_heading} body={copy.browser_body} />
    <LegalSection heading={copy.sharing_heading} body={copy.sharing_body} />
    <LegalSection heading={copy.choices_heading} body={copy.choices_body} />
  </LegalSections>;
}

function PrivacySafeguardSections({ copy }: { copy: PrivacyCopy }) {
  return <LegalSections>
    <LegalSection heading={copy.improvement_heading} body={copy.improvement_body} />
    <LegalSection heading={copy.security_heading} body={copy.security_body} />
    <LegalSection heading={copy.evaluation_heading} body={copy.evaluation_body} />
  </LegalSections>;
}

function PrivacyContact({ copy }: { copy: PrivacyCopy }) {
  return <aside className="mt-9.5 grid gap-1.5 rounded-2xl border-2 border-border bg-card p-5"><p className="font-extrabold">{copy.contact}</p><SupportEmailLink /></aside>;
}

/** Current data practices for the rebuilt web app, rendered in the active locale. */
export function PrivacyPolicy() {
  const copy = useDict().privacy;
  return <LegalDocument title={copy.title} updated={copy.updated} version={copy.version} intro={copy.intro}>
    <PrivacyCoreSections copy={copy} />
    <PrivacySafeguardSections copy={copy} />
    <PrivacyContact copy={copy} />
  </LegalDocument>;
}
