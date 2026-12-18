/**
 * SUT: the API Worker's request gateway, entered as the Worker is entered, for
 * the Agent-side OpenAPI documents. Every advertised operation must reach its
 * intended receiver — this Worker's native agent tier, or the edge in process.
 *
 * Issue #1005 AC1: every operation advertised by a generated OpenAPI document
 * must be reachable through the edge's service binding route. The edge is the
 * gateway — an advertised operation the edge 404s is a phantom surface. This
 * test drives the real gateway (createWorkerApp) for every operation in the
 * committed generated documents and asserts the request reaches the intended
 * receiver (this Worker's native agent tier, or the USERS binding in the
 * sibling Users reachability test).
 *
 * #1605 deleted the container receiver this file used to partition against, and
 * with it the last way an advertised operation could be served from outside this
 * Worker: a marker-less Agent operation is now a native-tier route or a phantom.
 *
 * Issue #1601 added the second `x-runtime: "edge"` operation. That committed
 * marker means the edge itself owns the runtime, so those operations must never
 * be forwarded into a downstream agent runtime: the native stream reaches the
 * edge's own agent tier, and the in-process adoption reaches no downstream
 * receiver at all. Their expected receiver is derived from the production route
 * table (`src/gateway/route-table.ts`), not a path list kept here.
 *
 * Issue #1596 added the edge's own readiness answer, which that marker cannot
 * express: the container kept its own richer `/healthz` and mounted it, so
 * `GET /healthz` had to stay in the generated Python inventory — the marker
 * means "not a Python runtime route" and would have stripped it (its Python
 * document is deleted with the rest of the tree in #1607). It is named in the
 * table below instead, and pinned to the document by its own test.
 *
 * Each receiver class is a partition with its own test and its own straight-line
 * assertions: an operation never picks which assertion runs.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createWorkerApp } from "../src/app.ts";
import { nativeAgentReceiver, type NativeAgentCall } from "./doubles/native-agent-receiver.ts";
import { gatewayEnv, stubCtx } from "./doubles/entry-env.ts";
import { AGENT_TIER_ROUTES } from "../src/gateway/route-table.ts";
import {
  advertisedOperations, authed, concretePath, readAdvertisedDocument, type AdvertisedOperation,
} from "./doubles/advertised-operations.ts";

/** The advertised Agent operations the edge answers itself *without* the
 * `x-runtime: "edge"` marker. `GET /healthz` became the gateway's own readiness
 * answer in #1596: the CD smoke probes this origin, so a deploy whose agent
 * runtime has not started (or was stopped) must still report a healthy deploy.
 * Every OTHER advertised operation keeps the strict phantom-surface rule:
 * exactly one receiver, never zero. */
const EDGE_NATIVE_OPERATIONS = new Set(["GET /healthz"]);

function operationKey(operation: AdvertisedOperation): string {
  return `${operation.method} ${operation.path}`;
}

/** Whether the production route table serves this operation on the edge's own
 * native agent tier, whose entries carry the inventory's method and template. */
function isNativeTierRoute(operation: AdvertisedOperation): boolean {
  return AGENT_TIER_ROUTES.some((route) => route.method === operation.method && route.template === operation.path);
}

/** Who serves an advertised Agent operation, now that the edge carries no
 * container (#1605): this Worker's native agent tier, or the edge in process —
 * the `x-runtime: "edge"` marker with no native-tier route, plus the
 * marker-less edge-native table above. */
type AgentReceiver = "nativeTier" | "inProcess";

function agentReceiver(operation: AdvertisedOperation): AgentReceiver {
  if (EDGE_NATIVE_OPERATIONS.has(operationKey(operation))) return "inProcess";
  return isNativeTierRoute(operation) ? "nativeTier" : "inProcess";
}

/** Every advertised Agent operation that carries no `x-runtime` marker and is
 * not in the edge-native table — the set the phantom-surface rule governs
 * directly, because the marker was the container's routing decision. */
function markerlessOperations(): AdvertisedOperation[] {
  return advertisedOperations(readAdvertisedDocument("agent-openapi.json"))
    .filter((operation) => operation.runtime !== "edge" && !EDGE_NATIVE_OPERATIONS.has(operationKey(operation)));
}

/** The advertised Agent operations grouped by the receiver they must reach. */
function receiverPartitions(): Record<AgentReceiver, AdvertisedOperation[]> {
  const partitions: Record<AgentReceiver, AdvertisedOperation[]> = { nativeTier: [], inProcess: [] };
  for (const operation of advertisedOperations(readAdvertisedDocument("agent-openapi.json"))) {
    partitions[agentReceiver(operation)].push(operation);
  }
  return partitions;
}

interface AgentDriveResult {
  readonly calls: NativeAgentCall[];
  readonly label: string;
}

async function driveAgentOperation(operation: AdvertisedOperation): Promise<AgentDriveResult> {
  const calls: NativeAgentCall[] = [];
  const app = createWorkerApp({ authenticate: authed, agentTurns: nativeAgentReceiver(calls) });
  const res = await app.request(concretePath(operation.path), { method: operation.method }, gatewayEnv(), stubCtx);
  const label = `${operation.method} ${operation.path}`;
  assert.equal(res.status !== 404, true, `${label} must not 404`);
  return { calls, label };
}

async function assertNativeTierReceiver(operation: AdvertisedOperation): Promise<void> {
  const { calls, label } = await driveAgentOperation(operation);
  assert.equal(calls.length, 1, `${label} must reach exactly one edge-native receiver`);
}

async function assertInProcessReceiver(operation: AdvertisedOperation): Promise<void> {
  const { calls, label } = await driveAgentOperation(operation);
  assert.equal(calls.length, 0, `${label} is served in process and must reach no native receiver`);
}

void test("every edge-native operation is still advertised in the Agent document", () => {
  const advertised = new Set(advertisedOperations(readAdvertisedDocument("agent-openapi.json")).map(operationKey));
  assert.ok(EDGE_NATIVE_OPERATIONS.size > 0, "the edge-native table must name an operation, or this loop is vacuous");
  for (const key of EDGE_NATIVE_OPERATIONS) {
    assert.equal(advertised.has(key), true, `${key} is edge-native but no longer advertised — retire the entry here with it`);
  }
});

void test("every marker-less advertised Agent operation is a native-tier route", () => {
  const markerless = markerlessOperations();
  assert.equal(markerless.length > 0, true, "the document must advertise the marker-less routes this rule governs");
  for (const operation of markerless) {
    assert.equal(
      isNativeTierRoute(operation),
      true,
      `${operationKey(operation)} is advertised with no x-runtime marker and is not an agent-tier route in the route table — the edge would 404 an advertised route`,
    );
  }
});

void test("every native-tier Agent operation reaches exactly one edge-native receiver", async () => {
  const { nativeTier } = receiverPartitions();
  assert.equal(nativeTier.length > 0, true, "the native-tier partition must not be empty");
  for (const operation of nativeTier) await assertNativeTierReceiver(operation);
});

void test("every in-process Agent operation reaches no downstream receiver", async () => {
  const { inProcess } = receiverPartitions();
  assert.equal(inProcess.length > 0, true, "the in-process partition must not be empty");
  for (const operation of inProcess) await assertInProcessReceiver(operation);
});

void test("the two receiver partitions cover every advertised Agent operation", () => {
  const { nativeTier, inProcess } = receiverPartitions();
  const advertised = advertisedOperations(readAdvertisedDocument("agent-openapi.json"));
  assert.equal(nativeTier.length + inProcess.length, advertised.length);
});
