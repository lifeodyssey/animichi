/**
 * @vitest-environment jsdom
 *
 * SUT: the FE-T3C route wiring — `_stage.tsx` (persistent layout),
 * `settings.tsx` (deep-link dialog with the `?session=` back link), and
 * `_stage/routes/index.tsx` (the library). Source-shape assertions where the
 * route file itself is the contract (the ≤25-line composition law), plus a
 * mounted smoke render of the stage layout.
 */
import { readFileSync } from "node:fs";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shellCopyRecord } from "../../../src/components/stage-shell/shell-copy";
import { StageShellHost } from "../../../src/components/stage-shell/StageShellHost";
import { srcRoot } from "../state-ownership/scan";
import { renderWithLocale, setLanguages } from "../_i18n";

const SRC = srcRoot();
const copy = shellCopyRecord("ja");

vi.mock("../../../src/features/auth/ui/LoginModal", () => ({
  LoginModal: () => null,
}));

afterEach(cleanup);

setLanguages(["ja-JP"]);

function lineCount(path: string): number {
  return readFileSync(`${SRC}/${path}`, "utf8").split("\n").length;
}

describe("route file composition law", () => {
  it("settings.tsx stays a thin composition under 25 lines", () => {
    expect(lineCount("routes/settings.tsx")).toBeLessThanOrEqual(25);
  });

  it("_stage.tsx stays a thin composition under 25 lines", () => {
    expect(lineCount("routes/_stage.tsx")).toBeLessThanOrEqual(25);
  });

  it("the routes index stays a thin composition under 25 lines", () => {
    expect(lineCount("routes/_stage/routes/index.tsx")).toBeLessThanOrEqual(25);
  });

  it("the library index composes the host, never the transport", () => {
    const source = readFileSync(`${SRC}/routes/_stage/routes/index.tsx`, "utf8");
    expect(source).toContain("SavedRouteLibraryHost");
    expect(source).not.toMatch(/import[^\n]*useMyRoutes/u);
    expect(source).not.toContain("orpc");
  });

  it("settings carries the ?session= deep link and the in-place dialog host", () => {
    const source = readFileSync(`${SRC}/routes/settings.tsx`, "utf8");
    expect(source).toContain('createFileRoute("/settings")');
    expect(source).toContain("session");
    expect(source).toContain("SettingsRouteView");
  });
});

describe("StageShellHost composition", () => {
  it("renders the shell chrome and the children inside main", () => {
    renderWithLocale(<StageShellHost><div data-testid="stage-child">child</div></StageShellHost>);
    expect(screen.getByTestId("stage-child")).toBeTruthy();
    expect(screen.getByRole("link", { name: copy.wordmarkHome })).toBeTruthy();
  });

  it("the settings trigger opens the in-place dialog without navigating", async () => {
    const userEvent = (await import("@testing-library/user-event")).default;
    renderWithLocale(<StageShellHost><div>child</div></StageShellHost>);
    await userEvent.click(screen.getByRole("button", { name: copy.settingsOpen }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    /* The shell never navigated away: its chrome is still mounted (inert
     * behind the modal, which is correct focus-trap behavior). */
    expect(document.querySelector('[aria-label="' + copy.wordmarkHome + '"]')).not.toBeNull();
  });

  it("passes the canvas through the persistent slot", () => {
    renderWithLocale(<StageShellHost canvas={<div data-testid="the-canvas" />}><div>child</div></StageShellHost>);
    expect(screen.getByTestId("the-canvas")).toBeTruthy();
  });
});
