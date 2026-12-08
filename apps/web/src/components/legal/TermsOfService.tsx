import { useLocale } from "../../i18n/LocaleProvider";
import { termsFor } from "../../i18n/terms-copy";
import { LegalDocument, LegalSection, LegalSections } from "./LegalDocument";

/** The terms of service, rendered in the active locale. Clauses are numbered by their order. */
export function TermsOfService() {
  const copy = termsFor(useLocale());
  return <LegalDocument title={copy.title} updated={copy.updated} intro={copy.intro}>
    <LegalSections>
      {copy.sections.map(({ heading, body }, index) => <LegalSection key={heading} heading={`${String(index + 1)}. ${heading}`} body={body} />)}
    </LegalSections>
  </LegalDocument>;
}
