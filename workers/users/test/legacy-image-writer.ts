import type { SaveSavedRouteInput, SavedRoute } from "@animichi/contract";
import { assert, expect } from "vitest";
import type { UsersPrisma, UsersStatementBuilder } from "../src/db/prisma";
import { firstRow, insertSavedRoutePlan, toSavedRoute } from "../src/adapters/neon-saved-route-repo";
import { IDEMPOTENCY_EXECUTION_TIMEOUT_MS } from "../src/domain/saved-route-idempotency";
import { savedAtForStatus } from "../src/domain/saved-route-status";

/**
 * The pre-upgrade worker image, statement for statement. Migrations land
 * before workers are republished, so for a rollout window the old image keeps
 * writing a migrated database: its claim INSERT omits `created_at` (the
 * column default stamps it) and `attempt_id`, its reclaim UPDATE refreshes a
 * stale row without rotating any attempt, and its commit UPDATE matches the
 * ledger by composite key alone — no state, no attempt. These are the exact
 * shapes the parent commit sent, reproduced so the database-side guard can be
 * tested against the writers it exists to police, not against the new image
 * pretending to be old.
 */
export interface OldImageClaim {
  ownerUserId: string; op: string; key: string; fingerprint: string; expiresAt: string;
}

/** The old image's claim: one INSERT, every column the old code bound. */
export function oldClaimPlan(prisma: UsersPrisma, params: OldImageClaim) {
  return prisma.builder.public.saved_route_idempotency
    .insert([{
      owner_user_id: params.ownerUserId, op: params.op, key: params.key,
      fingerprint: params.fingerprint, result: null, result_id: null,
      expires_at: params.expiresAt,
    }])
    .returning("state", "result_id", "attempt_id", "created_at")
    .build();
}

/** The old image's takeover: refresh a stale row as this caller's claim —
 * `attempt_id` untouched, because the column postdates the image. */
export function oldReclaimPlan(prisma: UsersPrisma, params: OldImageClaim, now: number) {
  const isoNow = new Date(now).toISOString();
  const staleBefore = new Date(now - IDEMPOTENCY_EXECUTION_TIMEOUT_MS).toISOString();
  return prisma.builder.public.saved_route_idempotency
    .update({
      fingerprint: params.fingerprint, result: null, result_id: null,
      created_at: isoNow, expires_at: params.expiresAt, state: "in_progress",
    })
    .where((fields, fns) => fns.eq(fields.owner_user_id, params.ownerUserId))
    .where((fields, fns) => fns.eq(fields.op, params.op))
    .where((fields, fns) => fns.eq(fields.key, params.key))
    .where((fields, fns) => fns.or(
      fns.lte(fields.expires_at, isoNow),
      fns.and(fns.ne(fields.state, "committed"), fns.lte(fields.created_at, staleBefore)),
    ))
    .returning("attempt_id")
    .build();
}

export interface OldImageCommit {
  userId: string; input: SaveSavedRouteInput; now: number;
  ownerUserId: string; op: string; key: string;
}

/** The old image's ledger commit: composite key only, never state or attempt. */
function oldCommitLedgerPlan(builder: UsersStatementBuilder, params: OldImageCommit, snapshot: SavedRoute) {
  return builder.public.saved_route_idempotency
    .update({ state: "committed", result: snapshot, result_id: snapshot.id })
    .where((fields, fns) => fns.eq(fields.owner_user_id, params.ownerUserId))
    .where((fields, fns) => fns.eq(fields.op, params.op))
    .where((fields, fns) => fns.eq(fields.key, params.key))
    .build();
}

/** The old image's atomic commit: route INSERT and ledger UPDATE on one
 * transaction — the ledger's guard rejection must roll the route back with it. */
export async function oldImageCommit(prisma: UsersPrisma, params: OldImageCommit): Promise<SavedRoute> {
  return prisma.transaction(async (tx) => {
    const row = await firstRow(tx, insertSavedRoutePlan(prisma.builder, {
      user_id: params.userId, title: params.input.title, point_ids: params.input.point_ids,
      status: params.input.status,
      saved_at: savedAtForStatus(params.input.status, null, new Date(params.now).toISOString()),
      updated_at: new Date(params.now).toISOString(),
    }));
    assert.isDefined(row, "saved route insert returned no row");
    const snapshot = toSavedRoute(row);
    await tx.query(oldCommitLedgerPlan(prisma.builder, params, snapshot));
    return snapshot;
  });
}

/** Every message the driver wrapped an error in, walking its cause chain —
 * the guard's RAISE text can sit at any depth. */
export function errorText(error: unknown): string {
  const pending: unknown[] = [error];
  const messages: unknown[] = [];
  Array.from({ length: 8 }, () => {
    const node = pending.shift();
    const candidate = node as { message?: unknown; cause?: unknown } | undefined;
    messages.push(candidate?.message);
    pending.push(candidate?.cause);
  });
  return messages.filter((message): message is string => typeof message === "string").join(" | ");
}

/** A write the database guard must reject: accepted writes fail the assertion
 * as "the write was accepted", rejected ones must carry the rule's RAISE text. */
export async function expectGuardRejection(write: Promise<unknown>, rule: RegExp): Promise<void> {
  const text = await write.then(
    () => "the write was accepted",
    (error: unknown) => errorText(error),
  );
  expect(text).toMatch(rule);
}
