import { configure } from "@testing-library/react";
import { vi } from "vitest";

/**
 * The files that call this render the whole chat page, or a long list, in jsdom and query
 * it by role: on a machine whose CPU is contended they slow down rather than wait on
 * anything. In the gate runs of 2026-12-02 and 2026-12-03 their slowest cases needed up to
 * twice vitest's 5 s per case and ran past Testing Library's 1 s wait.
 */
const CONTENDED_TEST_TIMEOUT_MS = 10_000;
const CONTENDED_ELEMENT_WAIT_MS = 4_000;

/** Widen the calling file's budgets; call it before the file declares any case. */
export function applyCpuContentionBudget(): void {
  vi.setConfig({ testTimeout: CONTENDED_TEST_TIMEOUT_MS });
  configure({ asyncUtilTimeout: CONTENDED_ELEMENT_WAIT_MS });
}
