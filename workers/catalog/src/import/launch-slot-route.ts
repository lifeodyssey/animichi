import type { Context } from "hono";
import type { CatalogPrisma } from "../db/prisma";
import type { Env } from "../index";
import { egressSigningKeyFromEnv } from "../ingest/anitabi-egress";
import { distinctReservation } from "../ingest/daily-distinct";
import { consoleTelemetrySink } from "../media/telemetry";
import { runtimeEnvironment } from "../operational-config";
import type { ObjectStore } from "../publish/object-store";
import {
  manualCommandRefusal, manualSlot, productionLaunchDependencies, runManualLaunchAttempt,
  type CatalogReleaseMode, type LaunchSlotDependencies, type LaunchSlotResult, type ManualCommand,
} from "../scheduled/launch-catalog";
import { emitFirstFillSettlement, type SettlementTelemetry } from "../settlement/emit";
import { emitLaunchSlot, type LaunchReason } from "../settlement/launch-slot-event";
import type { AcquirePrisma, AdminRouteOptions } from "./admin-routes";
import { readLaunchRequest } from "./launch-slot-request";

export interface LaunchRouteOptions {
  launchDeps?: LaunchSlotDependencies;
  runManual?: typeof runManualLaunchAttempt;
  settle?: typeof emitFirstFillSettlement;
}

const STATUS = {
  already_claimed: 200, nothing_missing: 200, publish_already_active: 200,
  manual_not_production: 403, manual_not_launch_mode: 403,
  attempt_not_next: 409, prior_attempt_running: 409, already_complete: 409,
  prior_batch_incomplete: 409, no_final_run: 409,
  utc_day_mismatch: 422, attempt_invalid: 422, manual_attempt_limit: 429, daily_attempt_budget_insufficient: 429,
  work_failures: 502, egress_ceiling: 502, egress_refused: 502, daily_attempt_budget: 502,
  distinct_admission_denied: 502, deadline: 502, publish_invalid: 500, unexpected_error: 500,
  no_snapshot_store: 503, late_delivery: 500, cross_day_delivery: 500,
} satisfies Record<LaunchReason, number>;

function summary(result: LaunchSlotResult): Response {
  const { attempted, failed, ingested, reason, activated, outcome, claimed } = result;
  const success = outcome === "publish_only" ? activated === true : claimed && failed === 0;
  const status = reason ? STATUS[reason] : (success ? 200 : 500);
  return Response.json({ attempted, failed, ingested, reason: reason ?? null, activated: activated ?? false }, { status });
}

interface Execution {
  command: ManualCommand;
  started: number;
  deps: LaunchSlotDependencies & { telemetry: SettlementTelemetry | null };
  signal: AbortSignal;
  acquire: AcquirePrisma;
  options: AdminRouteOptions;
}

interface Resources {
  egressSigningKey: string;
  connStr: string;
  store: ObjectStore;
}

const STORE_METHODS: readonly (keyof ObjectStore)[] = ["get", "put", "getWithEtag", "putIfMatch", "list", "delete"];

async function resources(env: Env, options: AdminRouteOptions): Promise<Resources | null> {
  const egressSigningKey = await egressSigningKeyFromEnv(env);
  if (!egressSigningKey) return null;
  const connection = await options.resolveDb?.(env);
  if (!connection) return null;
  const url = new URL(connection.connStr);
  if (!url.hostname || !["postgres:", "postgresql:"].includes(url.protocol)) return null;
  const store = options.resolveStore?.(env);
  if (!store || !STORE_METHODS.every((method) => typeof store[method] === "function")) return null;
  return { egressSigningKey, connStr: connection.connStr, store };
}

async function execute(pass: Execution, { egressSigningKey, connStr, store }: Resources): Promise<Response> {
  const db = await pass.acquire(connStr);
  try {
    const reserveWork = distinctReservation(db.query, { nowMs: pass.deps.nowMs, reserveFloor: 0 });
    const upstream = { egressSigningKey, signal: pass.signal, reserveWork };
    const run = pass.options.runManual ?? runManualLaunchAttempt;
    const result = await run(db.query, store, upstream, pass.deps, pass.command);
    await settleScan(pass, db.query, store, result);
    return summary(result);
  } finally { await db.dispose(); }
}

async function settleScan(pass: Execution, query: CatalogPrisma, store: ObjectStore, result: LaunchSlotResult) {
  const { telemetry, nowMs } = pass.deps;
  if (!result.scan || telemetry === null) return;
  const settle = pass.options.settle ?? emitFirstFillSettlement;
  await settle(query, telemetry, store, result.scan, result.attempted, Math.max(0, nowMs() - pass.started));
}

function preflight(pass: Execution): Response | null {
  const slot = manualSlot(pass.command, pass.started);
  const reason = manualCommandRefusal(pass.command, slot, pass.started);
  if (!reason) return null;
  const result = { reason, attempted: 0, ingested: 0, failed: 0, skipped: 0 };
  emitLaunchSlot(pass.deps.telemetry, slot, result, 0);
  return summary(result);
}

async function dispatch(env: Env, pass: Execution): Promise<Response> {
  const refusal = preflight(pass);
  if (refusal) return refusal;
  const ready = await resources(env, pass.options).catch(() => null);
  if (!ready) return Response.json({ error: "unavailable" }, { status: 503 });
  return execute(pass, ready).catch(() => Response.json({ reason: "unexpected_error" }, { status: 500 }));
}

function launchDependencies(launch = productionLaunchDependencies()): Execution["deps"] {
  const { telemetry = { environment: "production", sink: consoleTelemetrySink() } } = launch;
  return { ...launch, telemetry };
}

export function launchSlotHandler(options: AdminRouteOptions, acquire: AcquirePrisma, mode: CatalogReleaseMode) {
  const deps = launchDependencies(options.launchDeps);
  return async (c: Context<{ Bindings: Env }>) => {
    const environment = runtimeEnvironment(c.env.ENVIRONMENT);
    if (environment !== "production" || mode !== "launch-first-fill") return c.json({ error: "forbidden" }, 403);
    const body = await readLaunchRequest(c.req.raw);
    if (typeof body === "number") return c.json({ error: "invalid_request" }, body);
    const { utcDay, slot, expectedAttempt, requestedBy, workflowRunId } = body;
    const command = { environment, mode, utcDay, slot, expectedAttempt, requestedBy, workflowRunId } as const;
    return dispatch(c.env, { command, started: deps.nowMs(), signal: c.req.raw.signal, deps, acquire, options });
  };
}
