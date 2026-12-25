/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus } from "../../../src/lib/auth/session";
import { WELCOME_SEEN_STORAGE_KEY } from "../../../src/lib/welcome-storage";
import { server } from "../../msw/node";
import { popularEmptyHandler } from "../../msw/popular";
import { usersSavedRoutesEmptyHandler } from "../../msw/users";
import { setLanguages } from "../_i18n";
import { renderHome } from "./_render";

let mockStatus: AuthStatus = "anonymous";
const navigate = vi.fn();
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => mockStatus }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));

const { HomeView, HomeRoute } = await import("../../../src/routes/index");

beforeEach(() => {
  setLanguages(["ja-JP"]);
  navigate.mockClear();
  window.localStorage.clear();
  server.use(popularEmptyHandler, usersSavedRoutesEmptyHandler);
});
afterEach(cleanup);

describe("root route dual state", () => {
  it("renders the 45/55 Search-First hero with interactive 16:9 split slider, search CTA and quiet quick chips", async () => {
    mockStatus = "anonymous";
    renderHome(<HomeView />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("あの景色");
    const slider = screen.getByRole("slider", { name: "アニメと実景の比較スライダー" });
    expect(slider.getAttribute("aria-valuenow")).toBe("50");
    slider.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(slider.getAttribute("aria-valuenow")).toBe("55");
    const search = screen.getByRole("searchbox", { name: "作品名・駅名・街から探す…" });
    expect(search.closest("form")?.getAttribute("action")).toBe("/chat");
    expect(screen.getByRole("button", { name: "順路を組む" }).getAttribute("type")).toBe("submit");
    expect(screen.getByRole("link", { name: "響け！ユーフォニアム" }).getAttribute("href")).toBe("/chat?q=%E9%9F%BF%E3%81%91%EF%BC%81%E3%83%A6%E3%83%BC%E3%83%95%E3%82%A9%E3%83%8B%E3%82%A2%E3%83%A0");
  });

  it("pins the Welcome Curtain under ?welcome=1 even for a returning visitor", () => {
    mockStatus = "anonymous";
    window.localStorage.setItem(WELCOME_SEEN_STORAGE_KEY, "1");
    renderHome(<HomeView welcomeParam="1" />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("あの景色");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("redirects a returning visitor straight to /chat when not pinned", () => {
    mockStatus = "anonymous";
    window.localStorage.setItem(WELCOME_SEEN_STORAGE_KEY, "1");
    renderHome(<HomeView />);
    expect(navigate).toHaveBeenCalledWith({ to: "/chat", replace: true });
  });

  it("renders the App Home for an authenticated user and navigates on search", async () => {
    mockStatus = "authenticated";
    renderHome(<HomeView />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Suzume" } });
    fireEvent.click(screen.getByRole("button", { name: "ルートを作る" }));
    await waitFor(() => { expect(screen.getByText("人気ランキング")).toBeTruthy(); });
  });

  it("wraps the view in the locale provider via HomeRoute", () => {
    mockStatus = "anonymous";
    renderHome(<HomeRoute />);
    expect(screen.getByRole("link", { name: "プライバシーポリシー" })).toBeTruthy();
  });

});

describe("hero search submit guard", () => {
  function submitSearch(value: string): boolean {
    const input = screen.getByRole("searchbox", { name: "作品名・駅名・街から探す…" });
    fireEvent.change(input, { target: { value } });
    const form = input.closest("form");
    if (form === null) throw new Error("search form missing");
    return fireEvent.submit(form);
  }

  it("blocks an empty or whitespace-only submit and never marks the welcome seen", () => {
    mockStatus = "anonymous";
    renderHome(<HomeView welcomeParam="1" />);
    expect(submitSearch("")).toBe(false);
    expect(submitSearch("   ")).toBe(false);
    expect(window.localStorage.getItem(WELCOME_SEEN_STORAGE_KEY)).toBeNull();
  });

  it("lets a real query through and marks the welcome curtain as seen", () => {
    mockStatus = "anonymous";
    renderHome(<HomeView welcomeParam="1" />);
    expect(submitSearch("宇治")).toBe(true);
    expect(window.localStorage.getItem(WELCOME_SEEN_STORAGE_KEY)).toBe("1");
  });
});

describe("Welcome Curtain split slider interaction", () => {
  it("honors home/end/shift keys and ignores unrelated keys", () => {
    mockStatus = "anonymous";
    renderHome(<HomeView />);
    const slider = screen.getByRole("slider", { name: "アニメと実景の比較スライダー" });
    fireEvent.keyDown(slider, { key: "Home" });
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    fireEvent.keyDown(slider, { key: "End" });
    expect(slider.getAttribute("aria-valuenow")).toBe("100");
    fireEvent.keyDown(slider, { key: "ArrowLeft", shiftKey: true });
    expect(slider.getAttribute("aria-valuenow")).toBe("85");
    fireEvent.keyDown(slider, { key: "x" });
    expect(slider.getAttribute("aria-valuenow")).toBe("85");
  });

  it("drags by pointer percentage and falls back to the initial split on zero width", () => {
    mockStatus = "anonymous";
    renderHome(<HomeView />);
    const slider = screen.getByRole("slider", { name: "アニメと実景の比較スライダー" });
    const frame = slider.parentElement;
    if (frame === null) throw new Error("curtain frame missing");
    const rectOf = (width: number): DOMRect => ({ left: 0, top: 0, width, height: 300, right: width, bottom: 300, x: 0, y: 0, toJSON: () => ({}) });
    const rect = vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(rectOf(200));
    Element.prototype.setPointerCapture = () => undefined;
    fireEvent.pointerDown(slider, { clientX: 50, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("25");
    fireEvent.pointerMove(slider, { clientX: 150, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("75");
    fireEvent.pointerUp(slider, { pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 190, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("75");
    fireEvent.pointerDown(slider, { clientX: 20, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("10");
    fireEvent.pointerCancel(slider, { pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 190, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("10");
    rect.mockReturnValue(rectOf(0));
    fireEvent.pointerDown(slider, { clientX: 190, pointerId: 1 });
    expect(slider.getAttribute("aria-valuenow")).toBe("50");
  });
});
