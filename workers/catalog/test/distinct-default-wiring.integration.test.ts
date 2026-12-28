/**
 * Integration regression for the DEFAULT scheduled handler's distinct-work
 * coordination (r3 item 1): no injected seams at all — the production wiring
 * of `createScheduledHandler()` itself, over disposable Postgres with all
 * upstreams stubbed at the egress/bangumi routes.
 *
 * Before the 06:00 daily run exists, the day's reserve is the full work cap:
 * a pre-06:00 TTL pass may refresh NOTHING new — not one upstream request —
 * and the 06:00 daily run then completes its whole 35-work inventory with
 * `status = complete`, the exact outcome the r2 reserve hole made impossible.
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createScheduledHandler } from "../src/scheduled/ingest-schedule";
import { TTL_REFRESH_CRON, DAILY_DISCOVER_CRON } from "../src/cron-config";
import {
  databaseDescribe,
  openPlaneSeams,
  planeDatabaseUrl,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { stubEgressSigningKey } from "./egress-stub";
import type pg from "pg";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

/** The 35 works of the day's inventory: known rows, so the new-work cap never binds. */
const DAILY_IDS = Array.from({ length: 35 }, (_, index) => String(100 + index));

let seams: PlaneSeams;
let pool: pg.Pool;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
}, 120_000);

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await seams.dispose();
});

/** The pass environment: the disposable database and the egress signing key. */
function passEnv(): { DATABASE_URL: string; ENVIRONMENT: string; INGEST_SIGNING_KEY: string } {
  return { DATABASE_URL: planeDatabaseUrl(), ENVIRONMENT: "production", INGEST_SIGNING_KEY: stubEgressSigningKey() };
}

/** Every upstream answered at its own route, with per-work distinct point coordinates. */
function healthyUpstream(): { count(): number } {
  let total = 0;
  const spread = new Map<string, number>();
  stubFetch((url) => {
    total += 1;
    if (url.includes("/calendar")) {
      return jsonResponse([{ items: DAILY_IDS.map((id) => ({ id: Number(id) })) }]);
    }
    if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work", eps: 12 });
    if (url.includes("/anitabi/points/")) {
      const id = url.split("/anitabi/points/")[1] ?? "";
      if (!spread.has(id)) spread.set(id, spread.size);
      const offset = (spread.get(id) ?? 0) / 100;
      return relayedResponse([{ id: "pt-" + id, name: "gate", lat: 36.1 + offset, lng: 139.6 + offset, ep: 1, s: 30 }]);
    }
    throw new Error(`unexpected upstream url: ${url}`);
  });
  return { count: () => total };
}

/** Seed the catalog: the 35 known daily works plus one stale raw row the TTL pass would otherwise refresh. */
async function seedCatalog(): Promise<void> {
  await truncateCatalogPool(pool);
  for (const id of DAILY_IDS) {
    await pool.query("INSERT INTO bangumi (id, title) VALUES ($1, $2)", [id, "work " + id]);
  }
  await pool.query(
    "INSERT INTO raw_anitabi (work_id, payload, fetched_at) VALUES ('999', '{}'::jsonb, now() - interval '2 days')",
  );
}

/** The durable status of today's daily run row. */
async function dailyStatus(): Promise<string | null> {
  const day = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query<{ status: string }>("SELECT status FROM catalog_runs WHERE run_id = $1", ["daily-" + day]);
  return rows[0]?.status ?? null;
}

databaseDescribe("the default handler's pre-06:00 reserve", () => {
  it("a pre-06:00 TTL pass makes zero upstream requests, then the daily run completes all 35 works", async () => {
    await seedCatalog();
    const upstream = healthyUpstream();

    // 01:17 UTC shape: no daily row exists for today. The TTL pass finds the
    // stale raw row — and refreshes nothing, because the day's whole work
    // budget is still owed to the run that has not started.
    await createScheduledHandler()({ cron: TTL_REFRESH_CRON }, passEnv());
    expect(upstream.count()).toBe(0);

    // 06:00: the daily run faces a ledger with 35 free slots and spends every
    // one of them on its inventory — the complete outcome the r2 hole made
    // impossible once TTL had eaten the day.
    await createScheduledHandler()({ cron: DAILY_DISCOVER_CRON }, passEnv());
    expect(await dailyStatus()).toBe("complete");
    const day = new Date().toISOString().slice(0, 10);
    const { rows } = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM bangumi WHERE id = ANY($1) AND EXISTS (SELECT 1 FROM points WHERE points.bangumi_id = bangumi.id)",
      [DAILY_IDS],
    );
    expect(Number(rows[0]?.n)).toBe(35);
    const { rows: ledger } = await pool.query<{ keys: number }>(
      "SELECT (SELECT count(*) FROM jsonb_object_keys(published_versions))::int AS keys FROM catalog_runs WHERE run_id = $1",
      ["distinct-" + day],
    );
    expect(ledger[0]?.keys).toBe(35);
  }, 300_000);
});
