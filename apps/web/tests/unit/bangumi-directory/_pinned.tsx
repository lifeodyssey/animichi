/** Wrap a directory page in a pinned-locale provider so unit tests read the
 * language they assert: `renderHome`'s provider follows the browser, which
 * makes the copy nondeterministic under jsdom's en-US navigator. */
import type { ReactElement, ReactNode } from "react";
import { LocaleProvider } from "../../../src/i18n/LocaleProvider";
import type { Locale } from "../../../src/i18n/locales";

export function Pinned({ children, locale }: { readonly children: ReactNode; readonly locale: Locale }): ReactElement {
  return <LocaleProvider pinned={locale}>{children}</LocaleProvider>;
}
