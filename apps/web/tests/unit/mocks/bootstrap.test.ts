/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const worker = { start: vi.fn(() => Promise.resolve(undefined)), stop: vi.fn() };
  return { worker, setupWorker: vi.fn(() => worker) };
});

vi.mock("msw/browser", () => ({ setupWorker: mocks.setupWorker }));

import { shouldStartDevMock, startDevMock } from "../../../src/mocks/bootstrap";
import { MOCK_AUTH_STORAGE_KEY } from "../../../src/mocks/data";

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState({}, "", "/");
  vi.clearAllMocks();
});

describe("dev mock bootstrap", () => {
  it("requires dev mode and the explicit mock flag", async () => {
    expect(shouldStartDevMock({ dev: true, mock: true })).toBe(true);
    expect(shouldStartDevMock({ dev: true, mock: false })).toBe(false);
    expect(shouldStartDevMock({ dev: false, mock: true })).toBe(false);
    await expect(startDevMock({ dev: true, mock: false })).resolves.toBeUndefined();
    await expect(startDevMock({ dev: false, mock: true })).resolves.toBeUndefined();
    await expect(startDevMock()).resolves.toBeUndefined();
    expect(mocks.setupWorker).not.toHaveBeenCalled();
  });

  it("starts MSW with the mock worker and auth query before hydration", async () => {
    window.history.replaceState({}, "", "/?mockAuth=signed-out");
    const handle = await startDevMock({ dev: true, mock: true });
    expect(mocks.setupWorker).toHaveBeenCalledTimes(1);
    expect(mocks.worker.start).toHaveBeenCalledWith({
      serviceWorker: { url: "/mockServiceWorker.js" },
      quiet: true,
      onUnhandledRequest: "bypass",
    });
    expect(sessionStorage.getItem(MOCK_AUTH_STORAGE_KEY)).toBe("signed-out");
    handle?.stop();
    expect(mocks.worker.stop).toHaveBeenCalledTimes(1);
  });

  it("does nothing during server-side rendering", async () => {
    vi.stubGlobal("window", undefined);
    const handle = await startDevMock({ dev: true, mock: true });
    expect(mocks.setupWorker).not.toHaveBeenCalled();
    expect(() => handle?.stop()).not.toThrow();
  });
});
