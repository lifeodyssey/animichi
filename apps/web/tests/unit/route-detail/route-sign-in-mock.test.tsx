/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouteSignInRequired } from "../../../src/features/route-detail/components/RouteDetailStates";
import { AppRouterContext } from "../_router";
import { setLanguages } from "../_i18n";

vi.mock("../../../src/lib/auth/mock-mode-flag", () => ({ MOCK_MODE_ENABLED: true }));

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
});

beforeEach(() => {
  setLanguages(["ja-JP"]);
});

describe("RouteSignInRequired in dev-mock mode", () => {
  it("offers a mock sign-in jump that preserves hl and the rest of the URL", () => {
    window.history.replaceState({}, "", `/routes/${ROUTE_ID}?hl=ja&keep=1#plan`);
    render(<AppRouterContext><RouteSignInRequired routeId={ROUTE_ID} hl="ja" /></AppRouterContext>);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("ログインするとこのルートを見られます");
    const link = screen.getByRole("link", { name: "ログイン" });
    expect(link.getAttribute("href")).toBe(`/routes/${ROUTE_ID}?hl=ja&keep=1&mockAuth=signed-in#plan`);
    expect(link.getAttribute("data-dev-mock-signin")).toBe("true");
    expect(screen.queryByRole("button", { name: "ログイン" })).toBeNull();
  });
});
