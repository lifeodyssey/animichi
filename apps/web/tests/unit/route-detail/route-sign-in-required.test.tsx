/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouteSignInRequired } from "../../../src/features/route-detail/components/RouteDetailStates";
import { sendMagicLink } from "../../../src/lib/auth/neon-auth";
import { LOCALE_STORAGE_KEY } from "../../../src/lib/i18n/locale-storage";
import { AppRouterContext } from "../_router";
import { setLanguages } from "../_i18n";

vi.mock("../../../src/lib/auth/neon-auth", () => ({ sendMagicLink: vi.fn() }));
const send = vi.mocked(sendMagicLink);

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";

/** The page as the route renders it: no provider above it, the page owns its language. */
function renderPage(hl?: "ja" | "zh" | "en") {
  return render(<AppRouterContext><RouteSignInRequired routeId={ROUTE_ID} hl={hl} /></AppRouterContext>);
}

const heading = () => screen.getByRole("heading", { level: 1 }).textContent;

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
  vi.clearAllMocks();
});
beforeEach(() => {
  setLanguages(["ja-JP"]);
});

/**
 * SUT: `RouteSignInRequired`, what a route's page says to a visitor with no
 * signed-in session: sign in to see this route, with the login one press away and
 * the way home beside it. The login returns to the same route.
 */
describe("RouteSignInRequired copy", () => {
  it("speaks Japanese, Chinese and English from ?hl=", () => {
    const titles = (["ja", "zh", "en"] as const).map((hl) => {
      const { unmount } = renderPage(hl);
      const title = heading();
      unmount();
      return title;
    });
    expect(titles).toEqual(["ログインするとこのルートを見られます", "登录后就能看这条路线", "Sign in to see this route"]);
  });

  it("offers a short sign-in button and the way home", () => {
    renderPage("zh");
    expect(screen.getByRole("button", { name: "登录" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "返回首页" }).getAttribute("href")).toBe("/");
  });

  it("opens the login dialog from the button and keeps it closed until then", () => {
    renderPage("en");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("closes the login dialog again and leaves the page as it was", () => {
    renderPage("en");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect([screen.queryByRole("dialog"), heading()]).toEqual([null, "Sign in to see this route"]);
  });
});

describe("RouteSignInRequired language", () => {
  it("puts the page, <html lang> and the login dialog in the ?hl= language of an English browser", () => {
    setLanguages(["en-US"]);
    renderPage("zh");
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    const dialog = screen.getByRole("dialog");
    expect([heading(), document.documentElement.lang]).toEqual(["登录后就能看这条路线", "zh"]);
    expect(within(dialog).getByRole("heading").textContent).toBe("登录");
    expect(within(dialog).getByLabelText("邮箱地址")).toBeTruthy();
  });

  it("follows the language the visitor chose when there is no ?hl=", () => {
    setLanguages(["en-US"]);
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh");
    renderPage();
    expect([heading(), document.documentElement.lang]).toEqual(["登录后就能看这条路线", "zh"]);
  });

  it("follows the browser when there is neither ?hl= nor a choice", () => {
    setLanguages(["en-US"]);
    renderPage();
    expect([heading(), document.documentElement.lang]).toEqual(["Sign in to see this route", "en"]);
  });
});

describe("RouteSignInRequired return", () => {
  function submitFrom(hl?: "ja" | "zh" | "en"): void {
    send.mockResolvedValue("sent");
    renderPage(hl);
    fireEvent.click(screen.getByRole("button", { name: hl === "zh" ? "登录" : "ログイン" }));
    fireEvent.change(screen.getByLabelText(hl === "zh" ? "邮箱地址" : "メールアドレス"), { target: { value: "fan@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: hl === "zh" ? "发送登录链接" : "ログインリンクを送信" }));
  }

  it("sends the magic link back to this same route and language", () => {
    submitFrom("zh");
    const next = encodeURIComponent(`/routes/${ROUTE_ID}?hl=zh`);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ callbackURL: `http://localhost:3000/auth/callback?next=${next}` }));
  });

  it("sends it back to the route alone when no language was named", () => {
    submitFrom();
    const next = encodeURIComponent(`/routes/${ROUTE_ID}`);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ callbackURL: `http://localhost:3000/auth/callback?next=${next}` }));
  });
});
