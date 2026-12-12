import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";
import { SelectionRequest } from "@animichi/agent/selection";
import { MODEL_DIGEST_FIELDS, SELECTION_DIGEST_FIELDS } from "@animichi/contract/turn-idempotency";
import { requestDigest } from "../src/agent/admission/request-intent.ts";
import type { AdmissionDatabase, ModelAdmissionRequest } from "../src/agent/admission/types.ts";
import { persistSelectionIntent } from "../src/agent/selection/selection-intent.ts";
import { nativeClient } from "../src/native-client.ts";

// The Prisma query builder is real. The transaction double records the insert without opening a connection.
const client = await nativeClient("postgres://unit:unit@127.0.0.1:1/unit");
after(async () => { await client.close(); });

function databaseAcceptingIntent(owner: string): AdmissionDatabase {
  const empty = { first: () => Promise.resolve(null) };
  const admissions = {
    where: () => ({ ...empty, where: () => empty }),
    create: (record: unknown) => Promise.resolve(record),
  };
  return { raw: client.raw, transaction: (callback: (tx: unknown) => unknown) => callback({
    query: () => Promise.resolve([{ owner }]), orm: { public: { AgentAdmission: admissions } },
  }) } as unknown as AdmissionDatabase;
}

function digestOf(fields: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

void test("the model digest includes each contract field in order", async () => {
  const request = {
    sessionId: "session", identityId: "owner", clientMessageId: "turn", payer: "byok",
    text: "Find a station", locale: "en", origin: { lat: 35, lng: 139 },
    modelIdentity: { provider: "openai-compatible", modelId: "fixture-model", baseUrl: "https://model.invalid/v1" },
  } satisfies ModelAdmissionRequest;
  assert.equal(await requestDigest(request), digestOf(MODEL_DIGEST_FIELDS.map((field) => request[field])));
});

void test("the selection insert stores a digest of the payer and validated selection in contract order", async () => {
  const request = {
    sessionId: "session", identityId: "owner", clientMessageId: "turn", payer: "anon" as const,
    selection: { of: "points" as const, pointIds: ["station"], origin: null, locale: "en" as const },
  };
  const fields = { payer: request.payer, selection: SelectionRequest.parse(request.selection) };
  const outcome = await persistSelectionIntent(databaseAcceptingIntent(request.identityId), request);
  assert.ok("admission" in outcome);
  assert.equal(outcome.kind, "created");
  assert.equal(outcome.admission.requestDigest, digestOf(SELECTION_DIGEST_FIELDS.map((field) => fields[field])));
});
