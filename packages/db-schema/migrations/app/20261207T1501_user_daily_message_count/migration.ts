#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/7d73a5f2acfa6928474c6f724649901767218fb8dde08645960a5ad271d98470/contract';
import startContract from '../../snapshots/7d73a5f2acfa6928474c6f724649901767218fb8dde08645960a5ad271d98470/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/b379566afa3d988c6c46b5671061e493a09aeaa4f2312320249315dfa19548e0/contract';
import endContract from '../../snapshots/b379566afa3d988c6c46b5671061e493a09aeaa4f2312320249315dfa19548e0/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, sql } from '@prisma/orm-postgres/migration';
import { USER_DAILY_MESSAGE_COUNT } from './user-daily-message-count.ts';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'agent_admissions',
        constraint: 'agent_admissions_anon_reservation_6033223e',
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'agent_admissions',
        constraint: 'agent_admissions_reservation_payer_fabfe634',
        expression: sql`quota_reserved_at IS NULL OR (payer IN ('anon', 'user') AND kind = 'model')`,
      }),
      USER_DAILY_MESSAGE_COUNT,
    ];
  }
}

await MigrationCLI.run(import.meta.url, M);
