/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthCallback } from "../../../src/components/auth/AuthCallback";
import { PrivacyPolicy } from "../../../src/components/legal/PrivacyPolicy";
import { TermsOfService } from "../../../src/components/legal/TermsOfService";
import { SettingsPage } from "../../../src/components/settings/SettingsPage";
import { StandalonePage } from "../../../src/components/StandalonePage";
import { ChatShell } from "../../../src/features/chat/components/ChatShell";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { DoorwaySummary } from "../../../src/features/seo/DoorwaySummary";
import { MAIN_CONTENT_ID, MainContent } from "../../../src/lib/MainContent";
import { readSource, srcRoot, walkSourceFiles } from "../state-ownership/scan";
import { renderWithLocale, setLanguages } from "../_i18n";

beforeEach(() => { setLanguages(["en-US"]); });
afterEach(cleanup);

function expectSingleMainTarget(): HTMLElement {
  expect(screen.getAllByRole("main")).toHaveLength(1);
  const main = screen.getByRole("main");
  expect(main.id).toBe(MAIN_CONTENT_ID);
  expect(main.getAttribute("tabindex")).toBe("-1");
  expect(document.querySelectorAll(`#${MAIN_CONTENT_ID}`)).toHaveLength(1);
  return main;
}

describe("MainContent landmark primitive", () => {
  it("renders a focusable <main id='main-content' tabIndex={-1}> and forwards props", () => {
    render(<MainContent className="demo-main" aria-label="Primary">Body</MainContent>);
    const main = expectSingleMainTarget();
    expect(main.className).toBe("demo-main");
    expect(main.getAttribute("aria-label")).toBe("Primary");
    expect(main.textContent).toBe("Body");
  });

  it("forbids raw <main> tags outside lib/MainContent.tsx and removes #main-content from __root.tsx", () => {
    const src = srcRoot();
    const rawMainFiles = walkSourceFiles(src).filter(
      (file) => file !== "lib/MainContent.tsx" && /<main[\s>]/u.test(readSource(src, file)),
    );
    expect(rawMainFiles).toEqual([]);
    expect(readSource(src, "routes/__root.tsx")).not.toContain('id="main-content"');
  });
});

describe("app shell layouts separate chrome from MainContent", () => {
  it("ChatShell keeps appbar and sidebar outside MainContent and tabs into panel content", async () => {
    const user = userEvent.setup();
    render(
      <ChatShell
        appbar={<header><button type="button">Mobile menu</button></header>}
        sidebar={<aside><button type="button">New journey</button></aside>}
        header={<div><h1>Chat</h1></div>}
        notices={null}
        body={<button type="button">First prompt chip</button>}
        dock={null}
        composer={<textarea aria-label="Message" />}
      />,
    );
    const main = expectSingleMainTarget();
    expect(main.contains(screen.getByRole("banner"))).toBe(false);
    expect(main.contains(screen.getByRole("complementary"))).toBe(false);
    main.focus();
    expect(document.activeElement).toBe(main);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "First prompt chip" }));
  });

  it("DoorwaySummary keeps TopBar and LandingFooter outside MainContent and tabs into search", async () => {
    const user = userEvent.setup();
    renderWithLocale(<DoorwaySummary />);
    const main = expectSingleMainTarget();
    expect(main.contains(screen.getByRole("banner"))).toBe(false);
    expect(main.contains(screen.getByRole("contentinfo"))).toBe(false);
    main.focus();
    expect(document.activeElement).toBe(main);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
  });
});

describe("settings and legal layouts separate chrome from MainContent", () => {
  it("SettingsPage keeps SettingsHeader and SettingsNav outside MainContent and tabs into preferences", async () => {
    const user = userEvent.setup();
    renderWithLocale(
      <SettingsPage auth="anonymous" baseUrl="https://api.example.com" chat={chatDictFor("en")} />,
    );
    const main = expectSingleMainTarget();
    expect(main.contains(screen.getByRole("banner"))).toBe(false);
    expect(main.contains(screen.getByRole("navigation", { name: /section/i }))).toBe(false);
    main.focus();
    expect(document.activeElement).toBe(main);
    await user.tab();
    expect(main.contains(document.activeElement)).toBe(true);
  });

  it("PrivacyPolicy keeps BackHome nav outside MainContent and tabs into legal prose", async () => {
    const user = userEvent.setup();
    renderWithLocale(<PrivacyPolicy />);
    const main = expectSingleMainTarget();
    const nav = screen.getByRole("navigation");
    expect(main.contains(nav)).toBe(false);
    main.focus();
    expect(document.activeElement).toBe(main);
    await user.tab();
    expect(main.contains(document.activeElement)).toBe(true);
    expect(nav.contains(document.activeElement)).toBe(false);
  });

  it("TermsOfService keeps BackHome nav outside MainContent and tabs into legal prose", async () => {
    const user = userEvent.setup();
    renderWithLocale(<TermsOfService />);
    const main = expectSingleMainTarget();
    const nav = screen.getByRole("navigation");
    expect(main.contains(nav)).toBe(false);
    main.focus();
    expect(document.activeElement).toBe(main);
    await user.tab();
    expect(main.contains(document.activeElement)).toBe(true);
    expect(nav.contains(document.activeElement)).toBe(false);
  });
});

describe("standalone and transient layouts expose MainContent", () => {
  it("StandalonePage renders MainContent", () => {
    renderWithLocale(<StandalonePage titleId="t" title="404" message="Missing" home="Home" />);
    expectSingleMainTarget();
  });

  it("AuthCallback renders MainContent while establishing session", () => {
    renderWithLocale(<AuthCallback onDone={() => undefined} establish={() => new Promise(() => undefined)} />);
    expectSingleMainTarget();
  });
});
