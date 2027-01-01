/**
 * SUT: `isSystemRefusal` in `src/ingest/run-ingest.ts` — which upstream
 * failures are OUR OWN system's refusals and must stop the launch batch
 * (`systemRefusal: true`), and which are an ordinary upstream failure that
 * stays a per-work failure.
 *
 * The three refusals the catalog must tell apart: the egress is not configured
 * (no signing key), the egress service refused the request itself, and the
 * egress refused because the UPSTREAM timed out — the last one is the
 * upstream's failure, not ours, so it must not stop the batch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANITABI_EGRESS_BASE_URL } from "../src/ingest/anitabi-egress";
import { Budget, type BudgetLimits } from "../src/ingest/budgets";
import { ingestRunWork } from "../src/ingest/run-ingest";
import type { UpstreamAccess } from "../src/ingest/sources";
import { stubEgressSigningKey } from "./egress-stub";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";

/** The seam is never reached: every case fails in the fetch, before any write. */
const seam = unreachableCatalogPrisma();
const WORK = "101";

/** No case may reach a real upstream: an unscripted fetch fails the case instead of leaving the machine. */
function noNetwork(input: unknown): Promise<Response> {
  return Promise.reject(new Error(`a test reached for the network: ${String(input)}`));
}

beforeEach(() => {
  vi.stubGlobal("fetch", noNetwork);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Bangumi answers its subject; the egress arm answers whatever `egress` returns. */
function upstream(egress: () => Response): (input: unknown) => Promise<Response> {
  return (input) =>
    Promise.resolve(String(input).startsWith(ANITABI_EGRESS_BASE_URL) ? egress() : Response.json({ name: "work" }));
}

/** The egress service's own refusal, under its marker and its reason header. */
function refusal(reason: string): Response {
  return new Response("refused", {
    status: 403,
    headers: { "x-egress-response": "refused-here", "x-egress-refusal": reason },
  });
}

function budget(): Budget {
  const limits: BudgetLimits = { workLimit: 10, requestLimit: 20 };
  return new Budget(limits);
}

/** The configured access: a runtime-generated signing key, never a literal. */
function access(): UpstreamAccess {
  return { egressSigningKey: stubEgressSigningKey() };
}

describe("ingestRunWork's system-refusal classification", () => {
  it("marks a missing egress signing key as a system refusal", async () => {
    vi.stubGlobal("fetch", upstream(() => Response.json({ points: [] })));
    const outcome = await ingestRunWork(seam, WORK, "daily-x", budget(), {});
    expect(outcome).toMatchObject({ outcome: "fetchFailed", source: "anitabi", systemRefusal: true });
  });
  it("marks the egress service's own refusal as a system refusal", async () => {
    vi.stubGlobal("fetch", upstream(() => refusal("ceiling")));
    const outcome = await ingestRunWork(seam, WORK, "daily-x", budget(), access());
    expect(outcome).toMatchObject({ outcome: "fetchFailed", source: "anitabi", systemRefusal: true });
  });
  it("keeps an egress refusal for an upstream timeout an ordinary failure", async () => {
    vi.stubGlobal("fetch", upstream(() => refusal("upstream-timeout")));
    const outcome = await ingestRunWork(seam, WORK, "daily-x", budget(), access());
    expect(outcome).toMatchObject({ outcome: "fetchFailed", source: "anitabi" });
    expect(outcome).not.toHaveProperty("systemRefusal");
  });
});
