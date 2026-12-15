import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentHarness } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { laneConfig, value } from "@earendil-works/pi-agent-core/harness/session";
import { nativeByokModels } from "../src/agent/host/native-models.ts";
import { OperationCredentials } from "../src/agent/host/operation-credentials.ts";
import { operationToolsContext, persistOperationInput, requireOperationTools } from "../src/agent/host/operation-tool-settings.ts";
import { guardedSession, guardedStore } from "./doubles/guarded-store.ts";

const BOUND_KEY = "x1x1-x1x1-x1x1-x1x1";
const refuseFetch = () => Promise.reject(new Error("No provider traffic is expected"));

async function operationInputSubject() {
  const origin = { lat: 35.0116, lng: 135.7681 };
  const { session } = await guardedStore(["a"]);
  const operationId = "operation-1";
  await persistOperationInput(session, operationId, {
    sessionId: session.metadata.id, identityId: "member", payer: "anon", clientMessageId: "message", text: "hello",
    locale: "ja", origin,
  }, BACKGROUND_CONTEXT);
  return { origin, session, operationId };
}

function operationToolResources(): Parameters<typeof operationToolsContext>[0] {
  return { db: { orm: { public: { AgentAdmission: { where: () => ({ first: () => Promise.resolve({ payer: "anon" }) }) } } } },
    server: { available: false } } as unknown as Parameters<typeof operationToolsContext>[0];
}

void test("operation input survives a single-character key and round-trips through tool context", async () => {
  const { origin, session, operationId } = await operationInputSubject();
  const storedRecord = await session.getValue(value<unknown>("animichi.operation.input", operationId), BACKGROUND_CONTEXT);
  assert.ok(storedRecord);
  assert.deepEqual(storedRecord.value, { locale: "ja", origin });
  const context = await operationToolsContext(operationToolResources(), new OperationCredentials(), session, operationId, BACKGROUND_CONTEXT);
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
