/**
 * @vitest-environment node
 *
 * SUT: the SSR half of `sendWorkbenchMagicLink` — workerd evaluates the
 * module without a `location` global, so the callback falls back to the
 * canonical `/chat` path instead of crashing at render time.
 */

import { describe, expect, it, vi } from "vitest";
import { sendWorkbenchMagicLink } from "../../../src/components/workbench/workbench-runtime";

vi.mock("../../../src/lib/auth/neon-auth", () => ({
  sendMagicLink: vi.fn(() => Promise.resolve("sent")),
}));

import { sendMagicLink } from "../../../src/lib/auth/neon-auth";

describe("sendWorkbenchMagicLink under SSR", () => {
  it("falls back to the canonical /chat callback when location is undefined", async () => {
    await sendWorkbenchMagicLink("fox@example.com");
    const calls = (sendMagicLink as ReturnType<typeof vi.fn>).mock.calls;
    const args = calls[0]?.[0] as { email: string; callbackURL: string } | undefined;
    expect(args?.callbackURL).toBe("/chat");
  });
});
