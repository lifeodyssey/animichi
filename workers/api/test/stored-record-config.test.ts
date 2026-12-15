import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { operationMeta } from "@earendil-works/pi-agent-core/harness/session";
import { KeyLiterals } from "../src/agent/egress/key-literals.ts";
import { redactValue } from "../src/agent/host/stored-record-redaction.ts";
import { guardedStore } from "./doubles/guarded-store.ts";

const BOUND_KEY = "x1x1-x1x1-x1x1-x1x1";
const UNBOUND_KEY = "y2y2-y2y2-y2y2-y2y2-y2y2";
const OPENAI_SHAPE = "sk-proj-0Aa0Aa0Aa0Aa0Aa0Aa0Aa0Aa";
const REDACTED = "[redacted]";
const literals = new KeyLiterals([BOUND_KEY]);

function laneConfigPayload() {
  return {
    model: { provider: `openai:${OPENAI_SHAPE}`, modelId: "team/sk-translator", apiKey: UNBOUND_KEY },
    baseUrl: `https://api.openai.com/v1/${BOUND_KEY}?key=${UNBOUND_KEY}`,
    headers: [{ name: `x-api-key-${BOUND_KEY}`, value: UNBOUND_KEY }],
    extra: `echo ${OPENAI_SHAPE} authorization: Bearer ${UNBOUND_KEY}`,
    note: `note ${BOUND_KEY}`, count: 7, label: "Uji",
    thinkingLevel: "off", activeToolNames: ["read", "grep"],
  };
}

function laneConfigExpected() {
  return {
    model: { provider: `openai:${OPENAI_SHAPE}`, modelId: "team/sk-translator", apiKey: REDACTED },
    baseUrl: `https://api.openai.com/v1/${REDACTED}?key=${REDACTED}`,
    headers: [{ name: `x-api-key-${REDACTED}`, value: REDACTED }],
    extra: `echo ${REDACTED} authorization: ${REDACTED}`,
    note: `note ${REDACTED}`, count: 7, label: "Uji",
    thinkingLevel: "off", activeToolNames: ["read", "grep"],
  };
}

void test("a lane config redacts reflected credentials while keeping every identity field exact", () => {
  const redacted = redactValue("pi.lane.config", laneConfigPayload(), literals);
  assert.deepEqual(redacted, laneConfigExpected());
});

function operationMetaFixture() {
  return { operationId: "operation-1", lane: "main", sourceTipId: null, startedAt: 1700000000000,
    intent: { kind: "run" as const, promptEntryIds: ["entry-1", "entry-2"] } };
}

function trickyOperationMeta() {
  return { ...operationMetaFixture(), operationId: "operation/sk-translator", lane: "lane/authorization:small",
    sourceTipId: "entry/token:small",
    intent: { kind: "run" as const, promptEntryIds: ["entry/sk-translator", "entry/authorization:small"] },
    apiKey: UNBOUND_KEY, extra: `echo ${OPENAI_SHAPE}`, note: `note ${BOUND_KEY}`, count: 7,
    headers: [{ name: `x-api-key-${BOUND_KEY}`, value: UNBOUND_KEY }],
    model: { provider: `openai:${OPENAI_SHAPE}`, modelId: "team/authorization:small", apiKey: UNBOUND_KEY,
      baseUrl: `https://api.openai.com/v1/${BOUND_KEY}?api_key=${UNBOUND_KEY}` } };
}

async function assertStoredMetaIdentity(): Promise<void> {
  const meta = operationMetaFixture();
  const { session } = await guardedStore([BOUND_KEY]);
  await session.setValue(operationMeta("operation-1"), meta, BACKGROUND_CONTEXT);
  const restoredMeta = await session.getValue(operationMeta("operation-1"), BACKGROUND_CONTEXT);
  assert.ok(restoredMeta);
  assert.deepEqual(restoredMeta.value, meta);
}

function expectedTrickyOperationMeta(tricky: ReturnType<typeof trickyOperationMeta>) {
  return {
    ...tricky, apiKey: REDACTED, extra: `echo ${REDACTED}`, note: `note ${REDACTED}`, count: 7,
    headers: [{ name: `x-api-key-${REDACTED}`, value: REDACTED }],
    model: { provider: `openai:${OPENAI_SHAPE}`, modelId: "team/authorization:small", apiKey: REDACTED,
      baseUrl: `https://api.openai.com/v1/${REDACTED}?api_key=${REDACTED}` },
  };
}

void test("real operation metadata keeps its identity through storage while reflected fields are exact", async () => {
  await assertStoredMetaIdentity();
  const tricky = trickyOperationMeta();
  assert.deepEqual(redactValue("pi.op.meta", tricky, literals), expectedTrickyOperationMeta(tricky));
});
