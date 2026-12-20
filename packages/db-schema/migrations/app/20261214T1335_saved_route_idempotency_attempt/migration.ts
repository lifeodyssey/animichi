#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/6c3fe696c2909582f730a9487d35ef60ccd5472749c2b926135376a335f3d20e/contract';
import endContract from '../../snapshots/6c3fe696c2909582f730a9487d35ef60ccd5472749c2b926135376a335f3d20e/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b379566afa3d988c6c46b5671061e493a09aeaa4f2312320249315dfa19548e0/contract';
import startContract from '../../snapshots/b379566afa3d988c6c46b5671061e493a09aeaa4f2312320249315dfa19548e0/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';
import { SAVED_ROUTE_IDEMPOTENCY_GUARD } from './attempt-guard.ts';

// Each in-flight claim of a saved-route idempotency key carries the attempt
// that owns it: the claim's INSERT mints one uuid, and every takeover's
// reclaim UPDATE mints a fresh one. The atomic commit's ledger UPDATE matches
// (owner, op, key) AND this attempt — a stalled claim holder that wakes after
// a takeover therefore matches zero rows, which rolls its route INSERT back
// with the transaction instead of landing a duplicate route behind the
// takeover's committed ledger row. Nullable because it is additive over rows
// written before it existed; a committed row's attempt is spent and never
// consulted again, so nothing backfills.
//
// The column is only half the guard: migrations run before workers are
// republished, and the old image's statements (claim INSERT without the
// column, reclaim UPDATE that does not rotate it, commit UPDATE that ignores
// it) cannot be reached by any application-side check. The raw-SQL half
// (attempt-guard.ts) turns the ownership rules into a BEFORE UPDATE trigger,
// so a mixed-version writer's stale commit or token-less takeover aborts its
// whole transaction — route INSERT included — instead of landing behind the
// new image's committed row.
export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'saved_route_idempotency',
        column: col('attempt_id', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
      }),
      SAVED_ROUTE_IDEMPOTENCY_GUARD,
    ];
  }
}

await MigrationCLI.run(import.meta.url, M);
