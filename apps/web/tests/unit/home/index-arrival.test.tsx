/**
 * @vitest-environment jsdom
 *
 * SUT: the index route's arrival rule — whether `/` hands a mobile visitor to
 * `/chat` or stays put with the saved-route list. The rule is data: auth state
 * plus what the saved-route read has answered.
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus } from "../../../src/lib/auth/session";
import {
  SPLASH_MOBILE_HANDOFF_ATTRIBUTE,
  SPLASH_RELEASE_ATTRIBUTE,
} from "../../../src/features/splash/splash-release";
import { server } from "../../msw/node";
import { popularEmptyHandler } from "../../msw/popular";
import {
  savedRoute,
  usersSavedRoutesAllStagesHandler,
  usersSavedRoutesEmptyHandler,
  usersSavedRoutesHeldHandler,
} from "../../msw/users";
import { setLanguages } from "../_i18n";
import { renderHome } from "./_render";

let mockStatus: AuthStatus = "anonymous";
const navigate = vi.fn();
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => mockStatus }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));

const { savedRoutesReading, shouldEnterChatOnArrival, shouldReleaseSplash } = await import(
  "../../../src/features/splash/index-arrival"
);
const { HomeView } = await import("../../../src/routes/index");

beforeEach(() => {
  setLanguages(["ja-JP"]);
  mockStatus = "anonymous";
  navigate.mockClear();
  server.use(popularEmptyHandler, usersSavedRoutesEmptyHandler);
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(SPLASH_RELEASE_ATTRIBUTE);
  document.documentElement.removeAttribute(SPLASH_MOBILE_HANDOFF_ATTRIBUTE);
});

describe("shouldEnterChatOnArrival", () => {
  it("waits for the auth answer instead of guessing", () => {
    expect(shouldEnterChatOnArrival("pending", "pending")).toBe(false);
  });

  it("keeps the doorway's hand-off for a signed-out mobile visitor", () => {
    expect(shouldEnterChatOnArrival("anonymous", "pending")).toBe(true);
    expect(shouldEnterChatOnArrival("anonymous", "empty")).toBe(true);
  });

  it("stays on the home list once the caller has a route", () => {
    expect(shouldEnterChatOnArrival("authenticated", "filled")).toBe(false);
  });

  it("waits for the saved-route read before deciding", () => {
    expect(shouldEnterChatOnArrival("authenticated", "pending")).toBe(false);
  });

  it("hands a caller with no route yet to chat", () => {
    expect(shouldEnterChatOnArrival("authenticated", "empty")).toBe(true);
  });

  it("stays on the retry a failed read offers", () => {
    expect(shouldEnterChatOnArrival("authenticated", "failed")).toBe(false);
  });
});

describe("shouldReleaseSplash", () => {
  it("waits for the answer instead of uncovering a decision in flight", () => {
    expect(shouldReleaseSplash("pending", "pending")).toBe(false);
    expect(shouldReleaseSplash("authenticated", "pending")).toBe(false);
  });

  it("releases / once it knows it is where the visitor stays", () => {
    expect(shouldReleaseSplash("authenticated", "filled")).toBe(true);
    expect(shouldReleaseSplash("authenticated", "failed")).toBe(true);
  });

  it("leaves the release to the chat it hands a mobile arrival to", () => {
    expect(shouldReleaseSplash("authenticated", "empty")).toBe(false);
    expect(shouldReleaseSplash("anonymous", "pending")).toBe(false);
  });
});

describe("savedRoutesReading", () => {
  it.each([
    { isPending: true, failed: false, count: 0, reading: "pending" },
    { isPending: false, failed: true, count: 0, reading: "failed" },
    { isPending: false, failed: false, count: 0, reading: "empty" },
    { isPending: false, failed: false, count: 2, reading: "filled" },
  ])("maps a $reading read", ({ isPending, failed, count, reading }) => {
    expect(savedRoutesReading(isPending, failed, count)).toBe(reading);
  });
});

describe("HomeView on a mobile viewport", () => {
  /** The pre-paint mark mobile carries; the hand-off reads only this. */
  beforeEach(() => {
    document.documentElement.setAttribute(SPLASH_MOBILE_HANDOFF_ATTRIBUTE, "");
  });

  it("stays on / with the saved route and releases the splash it is covering", async () => {
    mockStatus = "authenticated";
    server.use(usersSavedRoutesAllStagesHandler);
    renderHome(<HomeView />);
    expect(await screen.findByText(savedRoute.title)).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.documentElement.hasAttribute(SPLASH_RELEASE_ATTRIBUTE)).toBe(true);
    });
  });

  it("hands a caller with no route to chat", () => {
    mockStatus = "authenticated";
    server.use(usersSavedRoutesEmptyHandler);
    renderHome(<HomeView />);
    return waitFor(() => {
      expect(navigate).toHaveBeenCalledWith({ to: "/chat", replace: true });
    });
  });

  it("keeps the splash covering / until the saved-route read has answered", async () => {
    mockStatus = "authenticated";
    const read = usersSavedRoutesHeldHandler();
    server.use(read.handler);
    renderHome(<HomeView />);
    expect(await screen.findByText(/読み込んでいます/u)).toBeTruthy();
    expect(document.documentElement.hasAttribute(SPLASH_RELEASE_ATTRIBUTE)).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    read.answer();
    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith({ to: "/chat", replace: true });
    });
  });
});
