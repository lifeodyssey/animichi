/**
 * @vitest-environment jsdom
 */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsPage } from "../../../src/components/settings/SettingsPage";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { dictFor } from "../../../src/i18n/dictionaries";
import { LOCALES } from "../../../src/i18n/locales";
import { renderWithLocale, setLanguages } from "../_i18n";

afterEach(cleanup);

/** A phone at `/` is handed to `/chat` and never sees the doorway footer, so
 * the settings page is where a phone visitor reaches the legal pages. */
describe("the legal links on the settings page", () => {
  it.each(LOCALES)("close the page with the terms and the privacy policy in %s", (locale) => {
    setLanguages([locale]);
    renderWithLocale(<SettingsPage auth="anonymous" baseUrl="http://agent.test" chat={chatDictFor(locale)} />);
    const { landing } = dictFor(locale);
    const links = within(screen.getByRole("navigation", { name: landing.footer_nav })).getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([[landing.terms, "/terms"], [landing.privacy, "/privacy"]]);
    expect(screen.getAllByRole("link").slice(-2)).toEqual(links);
  });
});
