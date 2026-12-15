import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { laneConfig, operationMeta } from "@earendil-works/pi-agent-core/harness/session";
import { historyOperations } from "../src/agent/views/history-operations.ts";
import { guardedStore } from "./doubles/guarded-store.ts";

const REDACTED = "[redacted]";

const laneConfigSubject = () => ({ model: { provider: "openai", modelId: "model-e-i" }, thinkingLevel: "off" as const,
  activeToolNames: ["read"] });
const metaSubject = () => ({ operationId: "operation-e-i", lane: "main", sourceTipId: null, startedAt: 1700000000000,
  intent: { kind: "run" as const, promptEntryIds: ["entry-e-i"] } });

function extraFields(key: string): Record<string, unknown> {
  return { custom: `bound ${key} only`, jwt: "opaque-jwt-value", [`tag-${key}`]: key };
}

function assertCommonFields(value: Record<string, unknown>, key: string): void {
  assert.equal(value.custom, "bound [redacted] only");
  assert.equal(value.jwt, REDACTED);
  assert.equal(JSON.stringify(value).includes(`tag-${key}`), false);
}

async function assertLaneConfigRoundTrip(key: string): Promise<void> {
  const { session } = await guardedStore([key]);
  await session.setValue(laneConfig("main"), { ...laneConfigSubject(), ...extraFields(key) }, BACKGROUND_CONTEXT);
  const stored = await session.getValue(laneConfig("main"), BACKGROUND_CONTEXT);
  assert.ok(stored);
  assert.deepEqual(stored.value.model, laneConfigSubject().model);
  assert.equal(stored.value.thinkingLevel, "off");
  assert.deepEqual(stored.value.activeToolNames, ["read"]);
  assertCommonFields(stored.value as unknown as Record<string, unknown>, key);
}

function assertMetaIdentity(value: { operationId: string; lane: string; intent: unknown }): Record<string, unknown> {
  assert.equal(value.operationId, "operation-e-i");
  assert.equal(value.lane, "main");
  assert.deepEqual(value.intent, { kind: "run", promptEntryIds: ["entry-e-i"] });
  return value;
}

async function assertMetaRoundTrip(key: string): Promise<void> {
  const { session } = await guardedStore([key]);
  await session.setValue(operationMeta("operation-e-i"), { ...metaSubject(), ...extraFields(key) }, BACKGROUND_CONTEXT);
  const stored = await session.getValue(operationMeta("operation-e-i"), BACKGROUND_CONTEXT);
  assert.ok(stored);
  assertCommonFields(assertMetaIdentity(stored.value), key);
  const operations = await historyOperations(session, [], BACKGROUND_CONTEXT);
  assert.deepEqual(operations.active.map(({ intent }) => intent.kind), ["run"]);
}

void test("single-character keys keep reflected lane config structure and redact other fields", async () => {
  await assertLaneConfigRoundTrip("e");
  await assertLaneConfigRoundTrip("i");
});

void test("single-character keys keep operation metadata readable and redact other fields", async () => {
  await assertMetaRoundTrip("e");
  await assertMetaRoundTrip("i");
});

