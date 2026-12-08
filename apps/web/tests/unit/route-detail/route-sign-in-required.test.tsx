/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouteSignInRequired } from "../../../src/features/route-detail/components/RouteDetailStates";
import { sendMagicLink } from "../../../src/lib/auth/neon-auth";
import { renderWithLocale, setLanguages } from "../_i18n";

vi.mock("../../../src/lib/auth/neon-auth", () => ({ sendMagicLink: vi.fn() }));
const send = vi.mocked(sendMagicLink);

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
beforeEach(() => {
  setLanguages(["ja-JP"]);
});

/**
 * SUT: `RouteSignInRequired`, what a route's page says to a visitor with no
 * signed-in session: the route is available after sign-in, with the login one
 * press away and the way home beside it. The login returns to the same route.
 */
describe("RouteSignInRequired", () => {
  it("speaks Japanese, Chinese and English from the route's language", () => {
    const titles = (["ja", "zh", "en"] as const).map((locale) => {
      const { unmount } = renderWithLocale(<RouteSignInRequired routeId={ROUTE_ID} locale={locale} />);
      const title = screen.getByRole("heading", { level: 1 }).textContent;
      unmount();
      return title;
    });
    expect(titles).toEqual(["ログイン後に使えます", "登录后可用", "Available after sign-in"]);
  });

  it("offers the login and the way home", () => {
    renderWithLocale(<RouteSignInRequired routeId={ROUTE_ID} locale="ja" />);
    expect(screen.getByRole("button", { name: "ログインして続ける" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "ホームに戻る" }).getAttribute("href")).toBe("/");
  });

  it("opens the login dialog from the button and keeps it closed until then", () => {
    renderWithLocale(<RouteSignInRequired routeId={ROUTE_ID} locale="ja" />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "ログインして続ける" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("sends the magic link back to this same route and language", () => {
    send.mockResolvedValue("sent");
    renderWithLocale(<RouteSignInRequired routeId={ROUTE_ID} locale="zh" />);
    fireEvent.click(screen.getByRole("button", { name: "登录后继续" }));
    fireEvent.change(screen.getByLabelText("メールアドレス"), { target: { value: "fan@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "ログインリンクを送信" }));
    const next = encodeURIComponent(`/routes/${ROUTE_ID}?hl=zh`);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ callbackURL: `http://localhost:3000/auth/callback?next=${next}` }));
  });
});
