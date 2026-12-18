/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hydrateRoot: vi.fn(),
  startDevMock: vi.fn(() => Promise.resolve()),
  StartClient: () => null,
}));

vi.mock("react-dom/client", () => ({ hydrateRoot: mocks.hydrateRoot }));
vi.mock("@tanstack/react-start/client", () => ({ StartClient: mocks.StartClient }));
vi.mock("../../src/mocks/bootstrap", () => ({ startDevMock: mocks.startDevMock }));

afterEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
});

describe("browser client entry", () => {
  it("hydrates without starting the dev mock worker outside mock mode", async () => {
    await import("../../src/client");
    await vi.waitFor(() => {
      expect(mocks.hydrateRoot).toHaveBeenCalledTimes(1);
    });
    expect(mocks.startDevMock).not.toHaveBeenCalled();
  });
});
