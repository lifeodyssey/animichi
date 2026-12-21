/**
 * @vitest-environment jsdom
 *
 * SUT: the BYOK probe lifecycle of `useByokSettings` (consumed here through
 * its `ByokSettings` host) — abort discipline: a re-save, a clear, or the
 * hook's unmount aborts the superseded in-flight probe's signal, and the
 * generation guard keeps stale outcomes from painting over the panel.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ByokProbeOutcome as Outcome } from "../../../src/features/chat/byok-probe";
import { ByokSettings } from "../../../src/features/chat/components/ByokSettings";
import { chatDictFor } from "../../../src/features/chat/i18n";

const dict = chatDictFor("ja");
const KEY = "sk-secret-abcdef";

function fillAndSave(): void {
  fireEvent.change(screen.getByLabelText(dict.byok.apiKeyLabel), { target: { value: KEY } });
  fireEvent.change(screen.getByLabelText(dict.byok.modelLabel), { target: { value: "my-model" } });
  fireEvent.click(screen.getByRole("button", { name: dict.byok.save }));
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.clearAllMocks();
});

describe("ByokSettings — probe abort on supersede and unmount", () => {
  it("passes an abort signal to the probe and aborts it when the hook unmounts", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const probe = vi.fn((_base: string, signal?: AbortSignal) => {
      signals.push(signal);
      return new Promise<Outcome>(() => undefined);
    });
    const view = render(<ByokSettings dict={dict} auth="authenticated" baseUrl="http://agent.test" probe={probe} />);
    fillAndSave();
    await waitFor(() => { expect(signals.length).toBe(1); });
    view.unmount();
    expect(signals[0]?.aborted).toBe(true);
  });

  it("a clear aborts the in-flight probe", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const probe = vi.fn((_base: string, signal?: AbortSignal) => {
      signals.push(signal);
      return new Promise<Outcome>(() => undefined);
    });
    render(<ByokSettings dict={dict} auth="authenticated" baseUrl="http://agent.test" probe={probe} />);
    fillAndSave();
    await waitFor(() => { expect(signals.length).toBe(1); });
    fireEvent.click(screen.getByRole("button", { name: dict.byok.clear }));
    expect(signals[0]?.aborted).toBe(true);
  });

  it("a re-save after the first probe settles aborts nothing but supersedes by generation", async () => {
    /* The generation guard is the outcome-level fence; abort is the transport
     * one. A settled first probe leaves nothing in flight, so the re-save's
     * own signal is the only live one. */
    const signals: (AbortSignal | undefined)[] = [];
    const probe = vi.fn((_base: string, signal?: AbortSignal) => {
      signals.push(signal);
      return Promise.resolve<Outcome>({ kind: "ok", vision: true, definitive: true });
    });
    render(<ByokSettings dict={dict} auth="authenticated" baseUrl="http://agent.test" probe={probe} />);
    fillAndSave();
    await waitFor(() => { expect(signals.length).toBe(1); });
    await waitFor(() => { expect(screen.queryByRole("status")).toBeNull(); });
    fillAndSave();
    await waitFor(() => { expect(signals.length).toBe(2); });
    expect(signals[1]?.aborted).toBe(false);
  });
});
