/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DevMockSettings } from "../../../src/components/settings/DevMockSettings";
import { LocaleProvider } from "../../../src/i18n/LocaleProvider";

afterEach(cleanup);

function renderSettings(auth: "anonymous" | "authenticated" | "pending") {
  render(
    <LocaleProvider>
      <DevMockSettings auth={auth} />
    </LocaleProvider>,
  );
}

describe("dev mock settings controls", () => {
  it("exposes theme and signed-in/out mock account links", () => {
    renderSettings("authenticated");
    expect(screen.getByRole("heading", { name: "Dev mock mode" })).toBeTruthy();
    expect(screen.getByText(/Current mock account: signed-in/)).toBeTruthy();
    expect(screen.getByRole("switch")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Signed in" }).getAttribute("href")).toBe("/settings?mockAuth=signed-in");
    expect(screen.getByRole("link", { name: "Signed out" }).getAttribute("href")).toBe("/settings?mockAuth=signed-out");
  });

  it("reports the signed-out mock state", () => {
    renderSettings("anonymous");
    expect(screen.getByText(/Current mock account: signed-out/)).toBeTruthy();
  });
});
