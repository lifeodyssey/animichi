import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NEON_CALL_DEADLINE_MS } from "../src/neon-deadline";
import { carriesAtlasLeftovers } from "../src/atlas-leftovers";
import { readMissingCatalogTables } from "../src/catalog-tables";
import { provisionServiceRoles } from "../src/service-roles";
import { migrateSelected, preflightSelected } from "../src/selected-migration";
import { FIXED_NOW, makeApp, post, SERVICE_ROLE_PASSWORDS, testEnv } from "./migrate.worker.helpers";
import { dsnGivenToDriver } from "./neon-connection-string";
import { MIGRATIONS, TARGET } from "./sealed-migrations";

/* #1958 — every Neon HTTP call has a deadline, and it belongs to THAT call.
 *
 * On 2026-09-24 the migrator's staging apply hung in the Atlas-leftovers probe until CD's
 * preflight curl gave up after 60 s: a call that is only slow never throws, so `named` had
 * nothing to prefix and the log stayed empty. `@neondatabase/serverless@1.2.1` spreads
 * `fetchOptions` into `fetch` (`index.d.ts:463`, `index.mjs:1306`), so the deadline is an abort
 * signal the driver itself honours. Two ways this can go wrong are pinned here: a deadline
 * longer than CD's curl (curl gives up first) and one shared deadline over the whole apply
 * (which would abort a normal ~3-minute chain apply). The workerd integration arm holds the
 * lower bound from the other side (a 31 s round trip must succeed).
 */

/** Recognisable, and worth nothing: the scanner runs on every commit. */
const PLACEHOLDER = "REDACT_ME_PLACEHOLDER";
const DIRECT_DSN = `postgresql://migrator:${PLACEHOLDER}@ep-fixture.neon.tech/neondb`;
/** Short enough for the unit arm's 5 s budget. The value production passes is recorded before
 * capping, so shrinking the wait in stalling tests never shrinks the deadline under test. */
const STALL_MS = 50;

const prisma = vi.hoisted(() => ({ preview: vi.fn(), migrate: vi.fn() }));
vi.mock("../src/prisma-control", async (original) => ({
  ...await original<typeof import("../src/prisma-control")>(),
  previewPrisma: prisma.preview,
  migratePrisma: prisma.migrate,
}));

/** Records every delay passed to `AbortSignal.timeout`, optionally capping the real wait. */
function recordDeadlines(capMs?: number): number[] {
  const real = AbortSignal.timeout.bind(AbortSignal);
  const delays: number[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((delay: number) => {
    delays.push(delay);
    return real(capMs === undefined ? delay : Math.min(delay, capMs));
  });
  return delays;
}

interface NeonBody { readonly query?: string; readonly queries?: { query: string }[] }
interface NeonCall { readonly signal: AbortSignal | null | undefined }

function queryResult(query: string): { fields: { name: string }[]; rows: unknown[][] } {
  return query.includes("to_regclass") ? { fields: [{ name: "ledger" }], rows: [[null]] } : { fields: [], rows: [] };
}

function answerBody(body: NeonBody): Promise<Response> {
  if (body.queries !== undefined) {
    return Promise.resolve(Response.json({ results: body.queries.map(({ query }) => queryResult(query)) }));
  }
  return Promise.resolve(Response.json(queryResult(body.query ?? "")));
}

function serveNeonHttp(calls: NeonCall[]): void {
  vi.stubGlobal("fetch", (_input: unknown, options?: RequestInit) => {
    calls.push({ signal: options?.signal });
    return answerBody(JSON.parse(options?.body as string) as NeonBody);
  });
}

function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason as unknown;
  return reason instanceof Error ? reason : new Error("the call was aborted at its deadline");
}

function waitForAbort(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => { reject(abortReason(signal)); });
  });
}

/** Answers every call except the one `stalls` selects, which hangs until its signal aborts. */
function serveNeonHttpStalling(
  stalled: { signal?: AbortSignal | null },
  stalls: (body: NeonBody, options: RequestInit | undefined) => boolean,
): string[] {
  const bodies: string[] = [];
  vi.stubGlobal("fetch", (_input: unknown, options?: RequestInit) => {
    const raw = options?.body;
    if (typeof raw !== "string") return Promise.reject(new Error("unexpected neon body"));
    bodies.push(raw);
    const body = JSON.parse(raw) as NeonBody;
    if (stalls(body, options)) {
      stalled.signal = options?.signal;
      return waitForAbort(options?.signal);
    }
    return answerBody(body);
  });
  return bodies;
}

function connectionRole(options: RequestInit | undefined): string | undefined {
  const connection = dsnGivenToDriver(new Headers(options?.headers));
  return connection === "" ? undefined : new URL(connection).username;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: FIXED_NOW });
  prisma.preview.mockReset().mockResolvedValue({ ok: true, value: { targetHash: TARGET, markerHash: TARGET, migrations: [], usedLiveMarker: false } });
  prisma.migrate.mockReset().mockResolvedValue({ ok: true, value: { markerHash: TARGET, migrationsApplied: 0, applied: [] } });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function realApply() {
  const { app, token } = await makeApp({ migrationsDir: MIGRATIONS, selected: {
    preflight: (dsn, metadata) => preflightSelected(dsn, metadata, MIGRATIONS),
    migrate: (dsn, passwords, metadata) => migrateSelected(dsn, passwords, metadata, MIGRATIONS),
  } });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  return { app, token, logged: vi.spyOn(console, "error").mockImplementation(() => undefined) };
}

it("bounds a call inside the CD preflight's own 60 s curl, and above the platform's own cap", () => {
  expect(NEON_CALL_DEADLINE_MS).toBe(45_000);
});

it("gives every Neon HTTP call its own fresh deadline", async () => {
  const delays = recordDeadlines();
  const calls: NeonCall[] = [];
  serveNeonHttp(calls);
  await carriesAtlasLeftovers(DIRECT_DSN);
  await readMissingCatalogTables(DIRECT_DSN);
  await provisionServiceRoles(DIRECT_DSN, SERVICE_ROLE_PASSWORDS);
  // Six calls: the ledger probe, the catalog probe, three login probes and the batch.
  expect(delays).toEqual(Array.from({ length: 6 }, () => NEON_CALL_DEADLINE_MS));
  const signals = calls.map(({ signal }) => signal);
  expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  expect(new Set(signals).size).toBe(signals.length);
  expect(signals.some((signal) => signal?.aborted === true)).toBe(false);
});

it("answers migration_unavailable naming the sub-step whose call hit its deadline", async () => {
  const delays = recordDeadlines(STALL_MS);
  const stalled: { signal?: AbortSignal | null } = {};
  serveNeonHttpStalling(stalled, () => true);
  const { app, token, logged } = await realApply();
  const response = await app.request(post({}, token), undefined, { ...testEnv(), MIGRATOR_DATABASE_URL: DIRECT_DSN });
  const body = await response.json<{ error?: string; cause?: string }>();
  expect({ status: response.status, error: body.error }).toEqual({ status: 500, error: "migration_unavailable" });
  expect(body.cause).toMatch(/^carriesAtlasLeftovers: /);
  expect(delays).toEqual([NEON_CALL_DEADLINE_MS]);
  expect(stalled.signal?.aborted).toBe(true);
  expect(logged.mock.calls).toEqual([[expect.stringMatching(/^\[migrator\] apply threw: carriesAtlasLeftovers: /)]]);
});

it("names the login probe whose call hit its deadline, and sends no password statement", async () => {
  const delays = recordDeadlines(STALL_MS);
  const stalled: { signal?: AbortSignal | null } = {};
  const bodies = serveNeonHttpStalling(stalled, (body, options) => body.query === "SELECT 1" && connectionRole(options) === "catalog_svc");
  const { app, token, logged } = await realApply();
  const response = await app.request(post({}, token), undefined, { ...testEnv(), MIGRATOR_DATABASE_URL: DIRECT_DSN });
  const body = await response.json<{ error?: string; cause?: string }>();
  expect({ status: response.status, error: body.error }).toEqual({ status: 500, error: "migration_unavailable" });
  expect(body.cause).toMatch(/^authenticates catalog_svc: /);
  expect(bodies.some((raw) => raw.includes("ALTER ROLE"))).toBe(false);
  expect(stalled.signal?.aborted).toBe(true);
  expect(delays).toEqual(Array.from({ length: 4 }, () => NEON_CALL_DEADLINE_MS));
  expect(logged.mock.calls).toEqual([[expect.stringMatching(/^\[migrator\] apply threw: authenticates catalog_svc: /)]]);
});

it("names the provisioning batch whose call hit its deadline", async () => {
  const delays = recordDeadlines(STALL_MS);
  const stalled: { signal?: AbortSignal | null } = {};
  serveNeonHttpStalling(stalled, (body) => (body.queries?.length ?? 0) > 1);
  const { app, token, logged } = await realApply();
  const response = await app.request(post({}, token), undefined, { ...testEnv(), MIGRATOR_DATABASE_URL: DIRECT_DSN });
  const body = await response.json<{ error?: string; cause?: string }>();
  expect({ status: response.status, error: body.error }).toEqual({ status: 500, error: "migration_unavailable" });
  expect(body.cause).toMatch(/^provisionServiceRoles: /);
  expect(stalled.signal?.aborted).toBe(true);
  expect(delays).toEqual(Array.from({ length: 5 }, () => NEON_CALL_DEADLINE_MS));
  expect(logged.mock.calls).toEqual([[expect.stringMatching(/^\[migrator\] apply threw: provisionServiceRoles: /)]]);
});

it("rejects the catalog schema probe when its call hits its deadline", async () => {
  const delays = recordDeadlines(STALL_MS);
  const stalled: { signal?: AbortSignal | null } = {};
  serveNeonHttpStalling(stalled, () => true);
  await expect(readMissingCatalogTables(DIRECT_DSN)).rejects.toThrow();
  expect(delays).toEqual([NEON_CALL_DEADLINE_MS]);
  expect(stalled.signal?.aborted).toBe(true);
});
