import { rawSql } from '@prisma/orm-postgres/migration';

/**
 * The database-side half of the attempt guard: rows carry `attempt_id` (the
 * column this migration adds), and this trigger makes the column's ownership
 * rules invariants the mixed-version rollout cannot talk its way around.
 *
 * The rollout hazard: migrations run before workers are republished
 * (`docs/agents/database-and-migrations.md`), so for a window every live
 * request from the old image writes with the old statement shapes — a claim
 * INSERT that omits `attempt_id`, a reclaim UPDATE that does not rotate it, a
 * commit UPDATE that matches only (owner, op, key). Application-side guards
 * cannot see those rows at all. Three timings then let the old image double
 * a route behind the new image: an old claim's holder waking after a
 * takeover commits over it; an old writer reclaims a tokened claim without
 * rotating the token and later commits; an old commit lands between a
 * takeover and its atomic commit. A BEFORE UPDATE trigger raises inside the
 * writer's own transaction, so the route INSERT in that transaction rolls
 * back with the rejected UPDATE instead of surviving behind a 0-row ledger
 * write.
 *
 * The rules, and why the new image passes each one:
 * (i) a committed row's `result`/`result_id` are the answered request — only
 *     a full recycle into a fresh in-progress claim (both cleared together
 *     with the state) rewrites them. The new image never touches a
 *     committed row except to recycle it past retention; the old image's
 *     stale commit is blocked here.
 * (ii) an in-progress row with an attempt is taken over only by an UPDATE
 *     that rotates the attempt; the new image's reclaim always mints a fresh
 *     uuid. The old image's reclaim does not know the column, so its UPDATE
 *     leaves the old attempt value in place: rather than raising (which would
 *     deadlock a rollback to the old image forever), the guard clears the
 *     token in the updated row. That fences the previous new-image attempt
 *     symmetrically — its late atomic commit matches zero rows and rolls its
 *     route INSERT back — while the old image can reclaim and commit over the
 *     now-tokenless claim.
 * (iii) committing a live attempt's claim spends the attempt: the new atomic
 *     commit clears `attempt_id` as its commit voucher, and a writer that
 *     leaves the attempt in place is from before the column existed — blocked,
 *     which stops the old holder waking after a takeover, including after a
 *     later new-image takeover of an old-image claim.
 *
 * Rows written before the column existed (attempt_id NULL) are untouched by
 * (ii) and (iii), so the old image's own claim → replay → reclaim → commit
 * flow keeps working over a migrated database for its whole retirement.
 *
 * In the three-way interleave "old A → new B → rollback old C", old A and
 * old C both omit `attempt_id`, so the row trigger cannot tell the two old
 * callers apart. The committed-row immutability guard still guarantees that
 * the database holds at most one route: the first committer wins and the
 * later transaction rolls back in full, never producing a double write.
 */
export const SAVED_ROUTE_IDEMPOTENCY_GUARD = rawSql({
  id: 'saved-route-idempotency-attempt-guard',
  label: 'Guard saved-route idempotency takeovers against mixed-version writers',
  operationClass: 'additive',
  target: { id: 'postgres' },
  precheck: [],
  execute: [{
    description: 'create the saved-route idempotency attempt guard function',
    sql: `CREATE OR REPLACE FUNCTION public.guard_saved_route_idempotency_attempt() RETURNS trigger
      LANGUAGE plpgsql
      AS $function$
      BEGIN
        IF OLD.state = 'committed'
          AND NOT (NEW.state = 'in_progress' AND NEW.result IS NULL AND NEW.result_id IS NULL)
          AND (NEW.result IS DISTINCT FROM OLD.result OR NEW.result_id IS DISTINCT FROM OLD.result_id) THEN
          RAISE EXCEPTION 'saved_route_idempotency committed row %.% is answered and immutable', OLD.op, OLD.key;
        END IF;
        IF OLD.state = 'in_progress' AND OLD.attempt_id IS NOT NULL
          AND NEW.state = 'committed' AND NEW.attempt_id IS NOT NULL THEN
          RAISE EXCEPTION 'saved_route_idempotency commit of %.% must spend its attempt', OLD.op, OLD.key;
        END IF;
        IF OLD.state = 'in_progress' AND OLD.attempt_id IS NOT NULL
          AND NEW.state = 'in_progress' AND NEW.attempt_id IS NOT DISTINCT FROM OLD.attempt_id THEN
          NEW.attempt_id := NULL;
        END IF;
        RETURN NEW;
      END;
      $function$`,
  }, {
    description: 'fire the guard on every saved_route_idempotency row update',
    sql: `CREATE TRIGGER trg_saved_route_idempotency_attempt_guard
      BEFORE UPDATE ON public.saved_route_idempotency
      FOR EACH ROW EXECUTE FUNCTION public.guard_saved_route_idempotency_attempt()`,
  }],
  postcheck: [{
    description: 'verify the guard function and its row trigger exist',
    sql: `SELECT to_regprocedure('public.guard_saved_route_idempotency_attempt()') IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM pg_trigger AS trigger_record
        JOIN pg_class AS target_table ON target_table.oid = trigger_record.tgrelid
        JOIN pg_namespace AS target_namespace ON target_namespace.oid = target_table.relnamespace
        JOIN pg_proc AS guard_function ON guard_function.oid = trigger_record.tgfoid
        WHERE target_namespace.nspname = 'public'
          AND target_table.relname = 'saved_route_idempotency'
          AND trigger_record.tgname = 'trg_saved_route_idempotency_attempt_guard'
          AND trigger_record.tgenabled = 'O'
          AND guard_function.proname = 'guard_saved_route_idempotency_attempt'
          AND guard_function.pronamespace = target_namespace.oid
          AND NOT trigger_record.tgisinternal) AS result`,
  }],
});
