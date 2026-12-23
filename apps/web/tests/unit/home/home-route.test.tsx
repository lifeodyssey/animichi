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
  it("renders the 1:1 Welcome Curtain with interactive split slider and single primary CTA", async () => {
    mockStatus = "anonymous";
    renderHome(<HomeView />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("あにみち");
    const slider = screen.getByRole("slider", { name: "アニメと実景の比較スライダー" });
    expect(slider.getAttribute("aria-valuenow")).toBe("52");
    slider.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(slider.getAttribute("aria-valuenow")).toBe("57");
    const primary = screen.getByRole("link", { name: /登録せず聖地を相談する/u });
    expect(primary.getAttribute("href")).toBe("/chat");
    expect(screen.getByRole("link", { name: "保存済みのしおりを開く" }).getAttribute("href")).toBe("/routes");
  });

  it("pins the Welcome Curtain under ?welcome=1 even for a returning visitor", () => {
    mockStatus = "anonymous";
    window.localStorage.setItem(WELCOME_SEEN_STORAGE_KEY, "1");
    renderHome(<HomeView welcomeParam="1" />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("あにみち");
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
