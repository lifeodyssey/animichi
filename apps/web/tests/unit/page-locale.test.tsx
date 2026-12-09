/**
 * @vitest-environment jsdom
 */
import { RouterContextProvider } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useLocale } from "../../src/i18n/LocaleProvider";
import { PageLocaleProvider } from "../../src/i18n/page-locale";
import { setLanguages } from "./_i18n";
import { makeAppRouter } from "./_router";

beforeEach(() => { setLanguages(["en-US"]); });
afterEach(cleanup);

function Spoken() {
  return <output>{useLocale()}</output>;
}

function languageAt(address: string): string | null {
  render(<RouterContextProvider router={makeAppRouter(address)}><PageLocaleProvider><Spoken /></PageLocaleProvider></RouterContextProvider>);
  return screen.getByRole("status").textContent;
}

describe("PageLocaleProvider", () => {
  it.each([
    ["the language its link names", "/nowhere?hl=zh", "zh"],
    ["the visitor's when the link names none", "/nowhere", "en"],
    ["the visitor's when the link names one we do not speak", "/nowhere?hl=xx", "en"],
    ["the visitor's when the link's language is not a word", "/nowhere?hl=1", "en"],
  ])("speaks %s", (_rule, address, language) => {
    expect(languageAt(address)).toBe(language);
  });
});
