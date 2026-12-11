import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { describe, expect, it, vi } from "vitest";
import { catalogRouter, type CatalogContext } from "../src/router";
import { deferred } from "./deferred";
import { stubEgressSigningKey } from "./egress-stub";
import { countingCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { unanswered } from "./fakes/unanswered-request";

/**
 * A caller that leaves while the whole work is being fetched on its first ask
 * (the route in `router.ts` through `adapters/inbound/http/work-points.ts`). The
 * fetch is held by the request, not sent to the background, so the runtime would
 * end the invocation with the caller; the route therefore hands the whole run
 * to `waitUntil` as well, which keeps the invocation alive long enough for the
 * run to give its claim back. Without it the claim stays held for 15 minutes.
 */

const handler = new OpenAPIHandler(catalogRouter);
const CLAIM = { work_id: "3302", started_at: "2026-12-09T00:00:00.000Z" };

describe("a caller who leaves during the first ask's whole-work fetch", () => {
  it("hands the run to waitUntil and gives the claim back before that run settles", async () => {
    const asked = deferred();
    const caller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>((_url, init) => {
      asked.settle();
      return unanswered(init?.signal ?? caller.signal);
    });
    const held: Promise<unknown>[] = [];
    // published read, guard read, the stored answer read, the claim's UPDATE, and the release.
    const prisma = countingCatalogPrisma([], [], [], [CLAIM], [{ work_id: CLAIM.work_id }]);
    const context: CatalogContext = {
      prisma: prisma.query, fetchImpl, egressSigningKey: stubEgressSigningKey(),
      waitUntil: (run) => { held.push(run); },
    };
    const request = new Request("https://catalog.test/catalog/points-by-bangumi-id", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ bangumi_id: "3302" }), signal: caller.signal,
    });

    const answered = handler.handle(request, { context });
    await asked.promise;
    caller.abort(new Error("the asker left"));
    await answered;
    await Promise.all(held);

    expect(held).toHaveLength(1);
    expect(prisma.statements()).toBe(5);
  });
});
