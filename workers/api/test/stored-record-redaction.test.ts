import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentHarness } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { laneConfig, operationMeta, value } from "@earendil-works/pi-agent-core/harness/session";
import { KeyLiterals } from "../src/agent/egress/key-literals.ts";
import { nativeByokModels } from "../src/agent/host/native-models.ts";
import { OperationCredentials } from "../src/agent/host/operation-credentials.ts";
import { operationToolsContext, persistOperationInput, requireOperationTools } from "../src/agent/host/operation-tool-settings.ts";
import { redactEntry, redactMessage, redactValue } from "../src/agent/host/stored-record-redaction.ts";
import { guardedSession, guardedStore } from "./doubles/guarded-store.ts";

const BOUND_KEY = "x1x1-x1x1-x1x1-x1x1";
const UNBOUND_KEY = "y2y2-y2y2-y2y2-y2y2-y2y2";
const OPENAI_SHAPE = "sk-proj-0Aa0Aa0Aa0Aa0Aa0Aa0Aa0Aa";
const REDACTED = "[redacted]";
const literals = new KeyLiterals([BOUND_KEY]);
const refuseFetch = () => Promise.reject(new Error("No provider traffic is expected"));

function storedText(payload: unknown): string {
  return JSON.stringify(payload);
}

void test("an unknown namespace is deeply redacted rather than stored as committed", () => {
  const redacted = redactValue("pi.future.namespace", {
    credentials: { apiKey: BOUND_KEY, authorization: `Bearer ${UNBOUND_KEY}`, nested: { token: "opaque-session-token" } },
    provider: `openai echoed ${OPENAI_SHAPE}`,
    baseUrl: `https://api.openai.com/v1/${BOUND_KEY}?api_key=${UNBOUND_KEY}&auth_token=${UNBOUND_KEY}&client_secret=${UNBOUND_KEY}&format=json`,
    endpoints: [{ base_url: `https://${UNBOUND_KEY}@api.openai.com/v1` }],
    attributes: [{ name: `key-${BOUND_KEY}`, value: UNBOUND_KEY }],
    serialized: JSON.stringify({ token: UNBOUND_KEY }),
    ordinary: "Uji tea fields",
  }, literals);
  const text = storedText(redacted);

  assert.equal(text.includes(BOUND_KEY), false);
  assert.equal(text.includes(UNBOUND_KEY), false);
  assert.equal(text.includes(OPENAI_SHAPE), false);
  assert.equal(text.includes("opaque-session-token"), false);
  assert.equal(text.includes("Uji tea fields"), true);
  assert.equal((redacted as { credentials: { nested: { token: string } } }).credentials.nested.token, REDACTED);
});

void test("an unknown namespace committed without a bound key is still scrubbed by shape and field name", async () => {
  const { store, committed } = await guardedStore([]);
  await committed.commit([{ kind: "value", op: "set", namespace: "pi.future.namespace", key: "future",
    value: { token: UNBOUND_KEY, echo: OPENAI_SHAPE, ordinary: "Uji" } }], BACKGROUND_CONTEXT);
  const text = storedText(store.received.getCommitAttempts());

  assert.equal(text.includes(UNBOUND_KEY), false);
  assert.equal(text.includes(OPENAI_SHAPE), false);
  assert.equal(text.includes("Uji"), true);
});

void test("operation input survives a single-character key and round-trips through tool context", async () => {
  const origin = { lat: 35.0116, lng: 135.7681 };
  const { session } = await guardedStore(["a"]);
  const operationId = "operation-1";
  await persistOperationInput(session, operationId, {
    sessionId: session.metadata.id, identityId: "member", payer: "anon", clientMessageId: "message", text: "hello",
    locale: "ja", origin,
  }, BACKGROUND_CONTEXT);
  const storedRecord = await session.getValue(value<unknown>("animichi.operation.input", operationId), BACKGROUND_CONTEXT);
  assert.ok(storedRecord);
  assert.deepEqual(storedRecord.value, { locale: "ja", origin });

  const resources = { db: { orm: { public: { AgentAdmission: { where: () => ({ first: () => Promise.resolve({ payer: "anon" }) }) } } } },
    server: { available: false } } as unknown as Parameters<typeof operationToolsContext>[0];
  const context = await operationToolsContext(resources, new OperationCredentials(), session, operationId, BACKGROUND_CONTEXT);
  assert.deepEqual(requireOperationTools(context), { locale: "ja", origin, translation: undefined });
});

async function byokFor(modelId: string) {
  return nativeByokModels({ family: "openai-compatible", provider: "openai", modelId, baseUrl: "https://api.openai.com/v1", secret: BOUND_KEY }, refuseFetch);
}

async function firstLaneFixture(modelId: string) {
  const byok = await byokFor(modelId), { store, session } = await guardedStore([BOUND_KEY]);
  const first = await AgentHarness.create({ session, models: byok.models, model: byok.model }, BACKGROUND_CONTEXT);
  const firstLane = await first.harness.lane("main", BACKGROUND_CONTEXT);
  await firstLane.setModel({ provider: "openai", modelId }, BACKGROUND_CONTEXT);
  const readBackRecord = await session.getValue(laneConfig("main"), BACKGROUND_CONTEXT);
  assert.ok(readBackRecord);
  return { byok, store, first, firstLane, readBack: readBackRecord.value };
}

function assertReadBack(modelId: string, fixture: Awaited<ReturnType<typeof firstLaneFixture>>): void {
  assert.ok(fixture.readBack);
  assert.deepEqual(fixture.readBack, { model: { provider: "openai", modelId }, thinkingLevel: "off", activeToolNames: [] });
}

async function assertFirstLaneModel(modelId: string, fixture: Awaited<ReturnType<typeof firstLaneFixture>>): Promise<void> {
  const { byok, firstLane, readBack } = fixture;
  const reopenModel = byok.models.getModel(readBack.model.provider, readBack.model.modelId);
  assert.ok(reopenModel); assert.equal(reopenModel.id, modelId);
  const currentModel = await firstLane.getModel(BACKGROUND_CONTEXT);
  assert.ok(currentModel); assert.equal(currentModel.id, modelId);
}

async function assertReopenedLaneModel(modelId: string, fixture: Awaited<ReturnType<typeof firstLaneFixture>>): Promise<void> {
  const { byok, store, first, readBack } = fixture;
  await first.harness.close(BACKGROUND_CONTEXT);
  const opened = guardedSession(store, [BOUND_KEY]);
  const second = await AgentHarness.create({ session: opened.session, models: byok.models, model: byok.model }, BACKGROUND_CONTEXT);
  const restored = await (await second.harness.lane("main", BACKGROUND_CONTEXT)).getModel(BACKGROUND_CONTEXT);
  assert.ok(restored); assert.equal(restored.provider, readBack.model.provider); assert.equal(restored.id, readBack.model.modelId);
  await second.harness.close(BACKGROUND_CONTEXT);
}

async function assertModelReopens(modelId: string): Promise<void> {
  const fixture = await firstLaneFixture(modelId);
  assertReadBack(modelId, fixture);
  await assertFirstLaneModel(modelId, fixture);
  await assertReopenedLaneModel(modelId, fixture);
}

void test("real lane configs with token, authorization and sk-shaped model ids survive storage, lookup and harness reopen", async () => {
  await assertModelReopens("team/token:small"); await assertModelReopens("team/authorization:small"); await assertModelReopens("team/sk-translator");
});

void test("a lane config redacts reflected credentials while keeping every identity field exact", () => {
  const redacted = redactValue("pi.lane.config", {
    model: { provider: `openai:${OPENAI_SHAPE}`, modelId: "team/sk-translator", apiKey: UNBOUND_KEY },
    baseUrl: `https://api.openai.com/v1/${BOUND_KEY}?key=${UNBOUND_KEY}`,
    headers: [{ name: `x-api-key-${BOUND_KEY}`, value: UNBOUND_KEY }],
    extra: `echo ${OPENAI_SHAPE} authorization: Bearer ${UNBOUND_KEY}`,
    note: `note ${BOUND_KEY}`, count: 7, label: "Uji",
    thinkingLevel: "off", activeToolNames: ["read", "grep"],
  }, literals);
  assert.deepEqual(redacted, {
    model: { provider: `openai:${OPENAI_SHAPE}`, modelId: "team/sk-translator", apiKey: REDACTED },
    baseUrl: `https://api.openai.com/v1/${REDACTED}?key=${REDACTED}`,
    headers: [{ name: `x-api-key-${REDACTED}`, value: REDACTED }],
    extra: `echo ${REDACTED} authorization: ${REDACTED}`,
    note: `note ${REDACTED}`, count: 7, label: "Uji",
    thinkingLevel: "off", activeToolNames: ["read", "grep"],
  });
});

void test("real operation metadata keeps its identity through storage while reflected fields are exact", async () => {
  const meta = { operationId: "operation-1", lane: "main", sourceTipId: null, startedAt: 1700000000000,
    intent: { kind: "run" as const, promptEntryIds: ["entry-1", "entry-2"] } };
  const { session } = await guardedStore([BOUND_KEY]);
  await session.setValue(operationMeta("operation-1"), meta, BACKGROUND_CONTEXT);
  const restoredMeta = await session.getValue(operationMeta("operation-1"), BACKGROUND_CONTEXT);
  assert.ok(restoredMeta);
  assert.deepEqual(restoredMeta.value, meta);
  const tricky = { ...meta, operationId: "operation/sk-translator", lane: "lane/authorization:small",
    sourceTipId: "entry/token:small",
    intent: { kind: "run" as const, promptEntryIds: ["entry/sk-translator", "entry/authorization:small"] },
    apiKey: UNBOUND_KEY, extra: `echo ${OPENAI_SHAPE}`, note: `note ${BOUND_KEY}`, count: 7,
    headers: [{ name: `x-api-key-${BOUND_KEY}`, value: UNBOUND_KEY }],
    model: { provider: `openai:${OPENAI_SHAPE}`, modelId: "team/authorization:small", apiKey: UNBOUND_KEY,
      baseUrl: `https://api.openai.com/v1/${BOUND_KEY}?api_key=${UNBOUND_KEY}` } };
  assert.deepEqual(redactValue("pi.op.meta", tricky, literals), {
    ...tricky, apiKey: REDACTED, extra: `echo ${REDACTED}`, note: `note ${REDACTED}`, count: 7,
    headers: [{ name: `x-api-key-${REDACTED}`, value: REDACTED }],
    model: { provider: `openai:${OPENAI_SHAPE}`, modelId: "team/authorization:small", apiKey: REDACTED,
      baseUrl: `https://api.openai.com/v1/${REDACTED}?api_key=${REDACTED}` },
  });
});

void test("redaction rules handle non-record payloads, pending variants and rule-less fields", () => {
  assert.equal(redactValue("pi.pending.entry", null, literals), null);
  assert.deepEqual(redactEntry(null as never, literals), null);
  assert.deepEqual(redactEntry([`list ${BOUND_KEY}`] as never, literals), [`list ${REDACTED}`]);
  assert.deepEqual(redactValue("pi.pending.entry", {
    type: "message", payload: { role: "user", content: `hi ${BOUND_KEY}` },
  }, literals), { type: "message", payload: { role: "user", content: `hi ${REDACTED}` } });
  assert.deepEqual(redactValue("pi.pending.entry", {
    type: "custom", payload: `hi ${BOUND_KEY}`,
  }, literals), { type: "custom", payload: `hi ${REDACTED}` });
  assert.deepEqual(redactMessage({ role: "assistant", content: `plain ${BOUND_KEY}`, errorMessage: `err ${BOUND_KEY}` }, literals),
    { role: "assistant", content: `plain ${REDACTED}`, errorMessage: `err ${REDACTED}` });
  assert.deepEqual(redactValue("pi.result", {
    error: { message: `bad ${BOUND_KEY}`, details: `detail ${BOUND_KEY}`, code: "E" },
  }, literals), { error: { message: `bad ${REDACTED}`, details: `detail ${REDACTED}`, code: "E" } });
  assert.deepEqual(redactValue("pi.op.state", {
    errorMessage: `retry ${BOUND_KEY}`, attempt: 2,
  }, literals), { errorMessage: `retry ${REDACTED}`, attempt: 2 });
  assert.deepEqual(redactValue("pi.op.preparation", {
    messages: [{ role: "user", content: `prep ${BOUND_KEY}` }], retainedTail: "plain", previousSummary: `sum ${BOUND_KEY}`,
  }, literals), { messages: [{ role: "user", content: `prep ${REDACTED}` }], retainedTail: "plain", previousSummary: `sum ${REDACTED}` });
  assert.deepEqual(redactEntry({ type: "custom", id: "e1", message: { role: "user", content: [{ type: "text", text: `e ${BOUND_KEY}` }] } } as never, literals),
    { type: "custom", id: "e1", message: { role: "user", content: [{ type: "text", text: `e ${REDACTED}` }] } });
});

void test("reviewed content namespaces keep ordinary structure and redact literals in nested arrays", () => {
  const redacted = redactValue("pi.op.tool_args", {
    query: "Uji",
    headers: [{ name: "x-api-key", value: UNBOUND_KEY }],
    attempts: [{ detail: `first ${BOUND_KEY}`, count: 1 }, { detail: "second", count: 2 }],
  }, literals);

  assert.deepEqual(redacted, {
    query: "Uji",
    headers: [{ name: "x-api-key", value: UNBOUND_KEY }],
    attempts: [{ detail: `first ${REDACTED}`, count: 1 }, { detail: "second", count: 2 }],
  });
});
