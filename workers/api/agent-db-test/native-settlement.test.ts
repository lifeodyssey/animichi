import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentHarness, MemorySessionRepo } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { createModels, fauxProvider } from "@earendil-works/pi-ai";
import { prepareOperationSettlement, settleModelOperation } from "../src/agent/settlement/native-settlement.ts";
import { acceptOperation, dailyUsage, SETTLED_AT, settlementHarness } from "./settlement-harness.ts";
import { db, SESSION } from "./settlement-fixture.ts";
import { settlementModels } from "./settlement-models.ts";

void test("a durable refusal refunds the reserved UTC day exactly once after native cancellation", async () => {
  const repo = new MemorySessionRepo({ now: () => 1_789_000_000_000 });
  const session = await repo.create({ id: SESSION }, context);
  const provider = fauxProvider();
  const models = createModels(); models.setProvider(provider.provider);
  const { harness } = await AgentHarness.create({ session, models, model: provider.getModel() }, context);
  try {
    const lane = await harness.lane("main", context);
    await db.orm.public.AgentAdmission.create({ sessionId: SESSION, clientMessageId: "request", kind: "model", operationId: "refused", identityId: "anon_identity", payer: "anon", requestDigest: "digest", state: "accepted", rejectionReason: "identity_revoked", quotaUsageDate: "2026-09-09", quotaReservedAt: "2026-09-09T23:59:00Z" });
    await db.runtime().execute(db.raw.sql`INSERT INTO anon_daily_message_count (usage_date, anon_id, message_count) VALUES ('2026-09-09', 'anon_identity', 1) ON CONFLICT (usage_date, anon_id) DO UPDATE SET message_count = 1`.affectedCount().build());
    await db.orm.public.AgentSettlement.create({ operationId: "refused" });
    await lane.accept({ kind: "prompt", prompt: "hello", operationId: "refused" }, context);
    assert.equal(await prepareOperationSettlement(db, session, "refused", context), true);
    await lane.requestAbort("refused", context);
    await lane.drive({ operationId: "refused", waitForRetry: false }, context);
    assert.equal((await settleModelOperation(db, session, lane, "refused", context, 1_789_000_000_000))?.status, "aborted");
    assert.equal((await settleModelOperation(db, session, lane, "refused", context, 1_789_000_000_000))?.status, "aborted");
    const admission = await db.orm.public.AgentAdmission.where({ operationId: "refused" }).first();
    assert.ok(admission);
    assert.equal(admission.state, "settled");
    assert.ok(admission.quotaRefundedAt);
    const count = await db.runtime().query(db.raw.sql`SELECT message_count::text AS count FROM anon_daily_message_count WHERE usage_date = '2026-09-09' AND anon_id = 'anon_identity'`.returnsRow({ count: "pg/text@1" }).build());
    assert.equal(count[0]?.count, "0");
    assert.ok((await db.orm.public.AgentSettlement.where({ operationId: "refused" }).first())?.settledAt);
  } finally { await harness.close(context); await repo.close(context); }
});

void test("a timed-out round banks its recorded usage and keeps the count it reserved", async (test) => {
  const { session, lane } = await settlementHarness(test, [], undefined, settlementModels());
  await acceptOperation(session, lane, "anon-timed-out", "anon");
  await db.orm.public.AgentAdmission.where({ operationId: "anon-timed-out" }).update({ rejectionReason: "deadline_exceeded", quotaUsageDate: "2026-09-10", quotaReservedAt: "2026-09-10T00:30:00Z" });
  await db.runtime().execute(db.raw.sql`INSERT INTO anon_daily_message_count (usage_date, anon_id, message_count) VALUES ('2026-09-10', 'identity', 1) ON CONFLICT (usage_date, anon_id) DO UPDATE SET message_count = 1`.affectedCount().build());
  assert.equal((await lane.drive({ operationId: "anon-timed-out", waitForRetry: false }, context)).ok, true);
  await settleModelOperation(db, session, lane, "anon-timed-out", context, SETTLED_AT);
  assert.deepEqual(await dailyUsage(), [{ scope: "anon", requests: 1, input_tokens: 10, output_tokens: 20, cost_usd: "0.300000" }], "A timed-out round's recorded model usage must still be metered");
  const admission = await db.orm.public.AgentAdmission.where({ operationId: "anon-timed-out" }).first();
  assert.ok(admission);
  assert.equal(admission.state, "settled");
  assert.equal(admission.quotaRefundedAt, null, "A timed-out round must not refund its reserved count");
  const count = await db.runtime().query(db.raw.sql`SELECT message_count::text AS count FROM anon_daily_message_count WHERE usage_date = '2026-09-10' AND anon_id = 'identity'`.returnsRow({ count: "pg/text@1" }).build());
  assert.equal(count[0]?.count, "1");
});

void test("an errored round banks its recorded usage and refunds the signed-in counter it reserved", async (test) => {
  const { session, lane } = await settlementHarness(test, [], undefined, settlementModels());
  await db.runtime().execute(db.raw.sql`DELETE FROM user_daily_message_count`.affectedCount().build());
  await acceptOperation(session, lane, "user-errored", "user");
  await db.orm.public.AgentAdmission.where({ operationId: "user-errored" }).update({ rejectionReason: "identity_revoked", quotaUsageDate: "2026-09-10", quotaReservedAt: "2026-09-10T00:30:00Z" });
  await db.runtime().execute(db.raw.sql`INSERT INTO user_daily_message_count (usage_date, user_id, message_count) VALUES ('2026-09-10', 'identity', 1) ON CONFLICT (usage_date, user_id) DO UPDATE SET message_count = 1`.affectedCount().build());
  assert.equal((await lane.drive({ operationId: "user-errored", waitForRetry: false }, context)).ok, true);
  await settleModelOperation(db, session, lane, "user-errored", context, SETTLED_AT);
  assert.deepEqual(await dailyUsage(), [{ scope: "user", requests: 1, input_tokens: 10, output_tokens: 20, cost_usd: "0.300000" }], "An errored round's recorded model usage must still be metered");
  const admission = await db.orm.public.AgentAdmission.where({ operationId: "user-errored" }).first();
  assert.ok(admission);
  assert.ok(admission.quotaRefundedAt, "An errored round still refunds the count it reserved");
  const count = await db.runtime().query(db.raw.sql`SELECT message_count::text AS count FROM user_daily_message_count WHERE usage_date = '2026-09-10' AND user_id = 'identity'`.returnsRow({ count: "pg/text@1" }).build());
  assert.equal(count[0]?.count, "0");
});

void test("a durable signed-in refusal refunds the user counter it reserved", async () => {
  const repo = new MemorySessionRepo({ now: () => 1_789_000_000_000 });
  const session = await repo.create({ id: SESSION }, context);
  const provider = fauxProvider();
  const models = createModels(); models.setProvider(provider.provider);
  const { harness } = await AgentHarness.create({ session, models, model: provider.getModel() }, context);
  try {
    const lane = await harness.lane("main", context);
    await db.runtime().execute(db.raw.sql`DELETE FROM user_daily_message_count`.affectedCount().build());
    await db.orm.public.AgentAdmission.create({ sessionId: SESSION, clientMessageId: "user-request", kind: "model", operationId: "user-refused", identityId: "user_identity", payer: "user", requestDigest: "user-digest", state: "accepted", rejectionReason: "identity_revoked", quotaUsageDate: "2026-09-09", quotaReservedAt: "2026-09-09T23:59:00Z" });
    await db.runtime().execute(db.raw.sql`INSERT INTO user_daily_message_count (usage_date, user_id, message_count) VALUES ('2026-09-09', 'user_identity', 1) ON CONFLICT (usage_date, user_id) DO UPDATE SET message_count = 1`.affectedCount().build());
    await db.orm.public.AgentSettlement.create({ operationId: "user-refused" });
    await lane.accept({ kind: "prompt", prompt: "hello", operationId: "user-refused" }, context);
    assert.equal(await prepareOperationSettlement(db, session, "user-refused", context), true);
    await lane.requestAbort("user-refused", context);
    await lane.drive({ operationId: "user-refused", waitForRetry: false }, context);
    assert.equal((await settleModelOperation(db, session, lane, "user-refused", context, 1_789_000_000_000))?.status, "aborted");
    const admission = await db.orm.public.AgentAdmission.where({ operationId: "user-refused" }).first();
    assert.ok(admission);
    assert.equal(admission.state, "settled");
    assert.ok(admission.quotaRefundedAt);
    const count = await db.runtime().query(db.raw.sql`SELECT message_count::text AS count FROM user_daily_message_count WHERE usage_date = '2026-09-09' AND user_id = 'user_identity'`.returnsRow({ count: "pg/text@1" }).build());
    assert.equal(count[0]?.count, "0");
  } finally { await harness.close(context); await repo.close(context); }
});
