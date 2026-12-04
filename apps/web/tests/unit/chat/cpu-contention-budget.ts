import { configure } from "@testing-library/react";
import { vi } from "vitest";

/**
 * The files that call this are the chat test files whose cases ran out of time in the gate
 * runs of 2026-12-02 and 2026-12-03. Their cases are CPU-bound in jsdom, most of them
 * rendering the whole chat page or a long list: on a contended machine they slow down rather
 * than wait on anything, and the slowest needed up to twice vitest's 5 s per case and ran
 * past Testing Library's 1 s wait.
 */
const CONTENDED_TEST_TIMEOUT_MS = 10_000;
const CONTENDED_ELEMENT_WAIT_MS = 4_000;

/** Widen the calling file's budgets; call it before the file declares any case. */
export function applyCpuContentionBudget(): void {
  vi.setConfig({ testTimeout: CONTENDED_TEST_TIMEOUT_MS });
  configure({ asyncUtilTimeout: CONTENDED_ELEMENT_WAIT_MS });
}
