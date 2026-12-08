/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TermsOfService } from "../../src/components/legal/TermsOfService";
import { dictFor } from "../../src/i18n/dictionaries";
import { LOCALES } from "../../src/i18n/locales";
import { termsFor } from "../../src/i18n/terms-copy";
import { Route as TermsRoute } from "../../src/routes/terms";
import { renderWithLocale, setLanguages } from "./_i18n";
import { AppRouterContext } from "./_router";

const CLAUSE_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
const KANA = /[぀-ヿ]/u;
const CJK = /[぀-ヿ一-鿿]/u;

afterEach(cleanup);

function renderTerms(language: string): HTMLElement {
  setLanguages([language]);
  renderWithLocale(<TermsOfService />);
  return screen.getByRole("main");
}

/** A clause's own section, found by the number its heading carries. */
function clause(number: number): HTMLElement {
  const heading = screen.getByRole("heading", { level: 2, name: new RegExp(`^${String(number)}\\. \\S`, "u") });
  return heading.parentElement ?? heading;
}

describe("the terms of service", () => {
  it.each(LOCALES)("has exactly nine numbered clauses in %s", (locale) => {
    renderTerms(locale);
    const numbers = screen.getAllByRole("heading", { level: 2 }).map((heading) => Number.parseInt(heading.textContent, 10));
    expect(numbers).toEqual(CLAUSE_NUMBERS);
  });

  it.each(LOCALES)("gives every clause a body in %s", (locale) => {
    renderTerms(locale);
    const bodies = CLAUSE_NUMBERS.map((number) => clause(number).querySelector("p")?.textContent ?? "");
    expect(bodies.filter((body) => body.trim() === "")).toEqual([]);
    expect(new Set(bodies).size).toBe(CLAUSE_NUMBERS.length);
  });

  it.each(LOCALES)("shows the title, date and opening in %s", (locale) => {
    const page = within(renderTerms(locale));
    const copy = termsFor(locale);
    expect(page.getByRole("heading", { level: 1, name: copy.title })).toBeTruthy();
    expect(page.getByText(copy.updated)).toBeTruthy();
    expect(page.getByText(copy.intro)).toBeTruthy();
  });
});

describe("each language stays in its own script", () => {
  it("writes no Chinese or Japanese into the English terms", () => {
    expect(renderTerms("en").textContent).not.toMatch(CJK);
  });

  it("writes no Japanese kana into the Chinese terms", () => {
    expect(renderTerms("zh").textContent).not.toMatch(KANA);
  });

  it("writes every Japanese clause but the address in Japanese", () => {
    renderTerms("ja");
    const bodies = CLAUSE_NUMBERS.slice(0, -1).map((number) => clause(number).querySelector("p")?.textContent ?? "");
    expect(bodies.filter((body) => !KANA.test(body))).toEqual([]);
  });
});

describe("the links inside the terms", () => {
  it.each(LOCALES)("points clause 6 at the privacy policy in %s", (locale) => {
    renderTerms(locale);
    const link = within(clause(6)).getByRole("link", { name: dictFor(locale).privacy.title });
    expect(link.getAttribute("href")).toBe("/privacy");
  });

  it.each(LOCALES)("gives the support address as the contact in %s", (locale) => {
    renderTerms(locale);
    const link = within(clause(9)).getByRole("link", { name: "support@animichi.com" });
    expect(link.getAttribute("href")).toBe("mailto:support@animichi.com");
  });

  it.each(LOCALES)("leaves no unfilled placeholder and no GitHub link in %s", (locale) => {
    const page = renderTerms(locale);
    expect(page.textContent).not.toMatch(/[{}]/u);
    expect(page.innerHTML).not.toContain("github.com");
  });
});

describe("the /terms route", () => {
  it("negotiates the browser locale through its own provider", () => {
    setLanguages(["en-US"]);
    const renderRoute = TermsRoute.options.component as () => ReactNode;
    render(<AppRouterContext>{renderRoute()}</AppRouterContext>);
    expect(screen.getByRole("heading", { level: 1, name: termsFor("en").title })).toBeTruthy();
  });
});
