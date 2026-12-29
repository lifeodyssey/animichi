/**
 * Integration suite for `catalog_settlement` on the staging import and the
 * admin canary: the import's post-commit totals re-read from the staging
 * tables, and the canary's strict isolation from every other kind.
 */
import { databaseDescribe } from "./integration-db";
import { stubEgressSigningKey } from "./egress-stub";
import { exportCandidate } from "../src/publish/candidate-export";
import { buildManifest } from "../src/publish/manifest";
import { fakeSnapshotSource } from "./fakes/fake-snapshot-source";
import { runImportJob } from "../src/import/schedule";
import { emitImportSettlement } from "../src/settlement/import-settlement";
import { runCanaryCommand } from "../src/import/admin-commands";
import {
  healthyUpstream, launchPool, launchQuery, onlySettlement,
  openLaunchPlane, truncateLaunchPlane,
} from "./settlement-launch-fixture";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;
    constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; }
  },
}));

let disposePlane: () => Promise<void>;
beforeAll(async () => { disposePlane = await openLaunchPlane(); }, 120_000);
beforeEach(() => truncateLaunchPlane());
afterAll(() => disposePlane());

databaseDescribe("staging import settlement", () => {
  it("reports the imported snapshot's identifiers and post-commit totals", async () => {
    await launchPool().query("INSERT INTO bangumi (id, title) VALUES ('prod9', 'shadow')");
    await launchPool().query(
      "INSERT INTO points (id, bangumi_id, name, episode, time_seconds, location)"
      + " VALUES ('pp9', 'prod9', 'gate', 3, 42, ST_SetSRID(ST_MakePoint(139.6, 36.1), 4326)::geography)",
    );
    await launchPool().query(
      "INSERT INTO catalog_provenance (scope, entity_id, work_id, source) VALUES ('work', 'prod9', 'prod9', 'bangumi'),"
      + " ('point', 'pp9', 'prod9', 'anitabi')",
    );
    const exported = await exportCandidate(launchQuery(), "snapshots/snap-daily-2026-12-28-nonce/data");
    const manifest = buildManifest(exported, "snap-daily-2026-12-28-nonce", "daily-2026-12-28", "2026-12-28T00:00:00Z");
    const source = fakeSnapshotSource();
    source.setManifest(manifest);
    for (const object of exported.objects) {
      source.objects().set(object.key, { body: object.body });
    }
    await truncateLaunchPlane();

    const result = await runImportJob(launchQuery(), source.source);
    expect(result.status).toBe("imported");
    const lines: string[] = [];
    await emitImportSettlement(launchQuery(), { environment: "staging", sink: (line) => { lines.push(line); } },
      source.source, result, 321, () => Date.UTC(2026, 11, 29, 3, 0, 0));

    const settlement = onlySettlement(lines);
    expect(settlement).toMatchObject({
      env: "staging", kind: "import", runId: "import-2026-12-29", utcDay: "2026-12-29",
      imported: true, activated: true, failures: 0, scanned: false,
      snapshotId: manifest.snapshotId, sourceRunId: "daily-2026-12-28",
      committedWorks: manifest.counts.works, points: manifest.counts.points, provenance: manifest.counts.provenance,
      durationMs: 321,
    });
    expect(settlement.committedWorks).toBe(1);
    expect(settlement.points).toBe(1);
  }, 120_000);
});


databaseDescribe("canary settlement", () => {
  it("settles as canary with verified counts and no activation", async () => {
    healthyUpstream();
    const lines: string[] = [];
    const epochMs = Date.UTC(2026, 11, 29, 9, 0, 0);
    let ticks = 0;
    const clock = (): number => {
      ticks += 1;
      return epochMs + (ticks > 1 ? 5000 : 0);
    };
    const outcome = await runCanaryCommand(launchQuery(), epochMs, { egressSigningKey: stubEgressSigningKey() },
      { environment: "staging", sink: (line) => { lines.push(line); } }, clock);
    expect(outcome.runId).toBe("canary-2026-12-29");
    const settlement = onlySettlement(lines);
    expect(settlement).toMatchObject({
      kind: "canary", runId: "canary-2026-12-29", utcDay: "2026-12-29",
      scanned: true, activated: false, imported: false, snapshotId: null, sourceRunId: null,
      batch: null, durationMs: 5000,
    });
    expect(settlement.committedWorks).toBeGreaterThan(0);
    expect(settlement.due).toBe(4);
  }, 120_000);
});
