/**
 * @vitest-environment jsdom
 *
 * The /chat file route composes the v4 workbench (FE-T3A): these tests pin
 * the route-resolution and splash-release contracts only — the workbench
 * itself is behaviorally covered under tests/unit/workbench/.
 */
import { RouterProvider } from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getRouter } from "../../../src/router";
import { setLanguages } from "../_i18n";
import { server } from "../../msw/node";
import { healthzOkHandler } from "../../msw/chat-handlers";

vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => "authenticated" }));

afterEach(cleanup);

// jsdom does not implement scrollIntoView; the chat anchor effect needs a stub.
Element.prototype.scrollIntoView = () => undefined;

describe("/chat route", () => {
  it("resolves the file route and renders the A1 cold start", async () => {
    setLanguages(["ja"]);
    server.use(healthzOkHandler);
    const router = getRouter();
    await router.navigate({ to: "/chat" });
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/chat");
    });
    await waitFor(() => {
      expect(document.querySelector("[data-workbench]")).not.toBeNull();
    }, { timeout: 10000 });
  });

  it("releases the mobile splash once the route has actually rendered", async () => {
    setLanguages(["ja"]);
    server.use(healthzOkHandler);
    const router = getRouter();
    await router.navigate({ to: "/chat" });
    expect(document.documentElement.hasAttribute("data-splash-release")).toBe(false);
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(document.querySelector("[data-workbench]")).not.toBeNull();
    }, { timeout: 10000 });
    expect(document.documentElement.hasAttribute("data-splash-release")).toBe(true);
  });

  it("validates search params through parseChatSearch", async () => {
    server.use(healthzOkHandler);
    const router = getRouter();
    await router.navigate({ to: "/chat", search: { session: "s-9" } });
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ session: "s-9" });
    });
  });
});
