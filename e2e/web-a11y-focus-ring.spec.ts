import type { Page } from "@playwright/test";
import { expect, test, type AnonymousVisitor } from "./fixtures/anonymous-visitor";
import { solveTurnstileEntry } from "./helpers/turnstile";

/**
 * Dual-color `:focus-visible` indicator regression suite across `/`, `/chat`,
 * and `/settings` (WCAG 2.2 SC 2.4.7 Focus Visible & SC 1.4.11 Non-text
 * Contrast, plus Forced Colors Mode).
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "en-US",
  colorScheme: "light",
  serviceWorkers: "block",
});

type FocusAuditEntry = Readonly<{
  tag: string;
  label: string;
  hasVisibleIndicator: boolean;
}>;

async function auditTabStops(page: Page, maxTabs = 25): Promise<readonly FocusAuditEntry[]> {
  await page.evaluate(() => {
    document.body.tabIndex = -1;
    document.body.focus();
  });
  const seen = new Set<string>();
  const entries: FocusAuditEntry[] = [];
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press("Tab");
    const entry = await readFocusedIndicator(page);
    if (entry === null || seen.has(`${entry.tag}:${entry.label}`)) break;
    seen.add(`${entry.tag}:${entry.label}`);
    entries.push(entry);
  }
  return entries;
}

async function readFocusedIndicator(page: Page): Promise<FocusAuditEntry | null> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (el === null || el === document.body) return null;
    const hasRing = (node: Element | null): boolean => {
      if (node === null) return false;
      const s = getComputedStyle(node);
      return (s.outlineStyle !== "none" && Number.parseFloat(s.outlineWidth) > 0) || s.boxShadow !== "none";
    };
    const isRange = el.tagName === "INPUT" && el.getAttribute("type") === "range";
    const knob = isRange ? el.nextElementSibling?.nextElementSibling ?? null : null;
    const label = el.getAttribute("aria-label") ?? el.textContent.trim().slice(0, 40);
    return {
      tag: el.tagName.toLowerCase(),
      label,
      hasVisibleIndicator: isRange ? hasRing(knob) : hasRing(el) || hasRing(el.parentElement),
    };
  });
}

async function openChat(page: Page, visitor: AnonymousVisitor): Promise<void> {
  await visitor.stubSignedOutSession();
  await visitor.stubEntryTransport();
  await page.goto("/chat");
  await solveTurnstileEntry(page);
  await expect(page.getByRole("textbox")).toBeVisible();
  await expect(page.locator(".app-splash")).toBeHidden();
}

test.describe("dual-color focus ring visibility", () => {
  test("every tabbable control on / has a visible focus indicator including the comparison slider knob", async ({ page, anonymousVisitor }) => {
    await anonymousVisitor.stubSignedOutSession();
    await page.goto("/");
    await expect(page.getByRole("slider")).toBeVisible();
    const stops = await auditTabStops(page);
    expect(stops.length).toBeGreaterThan(0);
    expect(stops.filter((stop) => !stop.hasVisibleIndicator)).toEqual([]);
  });

  test("every tabbable control on /settings renders a visible focus indicator in day and night themes", async ({ page, anonymousVisitor }) => {
    await anonymousVisitor.stubSignedOutSession();
    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const dayStops = await auditTabStops(page);
    expect(dayStops.length).toBeGreaterThan(0);
    expect(dayStops.filter((stop) => !stop.hasVisibleIndicator)).toEqual([]);

    await page.evaluate(() => { document.documentElement.dataset.theme = "night"; });
    const nightStops = await auditTabStops(page);
    expect(nightStops.filter((stop) => !stop.hasVisibleIndicator)).toEqual([]);
  });

  test("every tabbable control on /chat renders a visible focus indicator", async ({ page, anonymousVisitor }) => {
    await openChat(page, anonymousVisitor);
    const stops = await auditTabStops(page);
    expect(stops.length).toBeGreaterThan(0);
    expect(stops.filter((stop) => !stop.hasVisibleIndicator)).toEqual([]);
  });

  test("Forced Colors Mode preserves a visible CSS outline on updated controls", async ({ page, anonymousVisitor }) => {
    await anonymousVisitor.stubSignedOutSession();
    await page.emulateMedia({ forcedColors: "active" });
    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const outlineStyle = await page.evaluate(() => {
      const active = document.activeElement;
      return active === null ? "none" : getComputedStyle(active).outlineStyle;
    });
    expect(outlineStyle).not.toBe("none");
  });
});
