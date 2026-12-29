/** Real export and separate staging baseline on the suite's disposable Postgres plane. */
import pg from "pg";
import { assert, afterAll, beforeAll, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { exportCandidate } from "../src/publish/candidate-export";
import { buildManifest } from "../src/publish/manifest";
import { importSnapshot } from "../src/import/import-snapshot";
import { fakeSnapshotSource } from "./fakes/fake-snapshot-source";
import {
  databaseDescribe,
  openPlanePrisma,
  planeDatabaseUrl,
  truncateCatalogPool,
  type PlanePrisma,
} from "./integration-db";

let pool: pg.Pool;
let query: CatalogPrisma;
let seam: PlanePrisma;

/** The production set the export reads: two works, one point, their provenance. */
async function seedProductionSet(): Promise<void> {
  await pool.query(
    "INSERT INTO bangumi (id, title, title_cn) VALUES ('prod1', 'Lucky Star', '幸運星'), ('prod2', 'Slow Loop', NULL)",
  );
  await pool.query(
    "INSERT INTO points (id, bangumi_id, name, episode, time_seconds, location)"
    + " VALUES ('pp1', 'prod1', 'gate', 3, 42, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography)",
    [139.6, 36.1],
  );
  await pool.query(
    "INSERT INTO catalog_provenance (scope, entity_id, work_id, source, attribution)"
    + " VALUES ('work', 'prod1', 'prod1', 'bangumi', $1), ('work', 'prod2', 'prod2', 'bangumi', NULL),"
    + " ('point', 'pp1', 'prod1', 'anitabi', NULL)", [JSON.stringify({ by: "bangumi" })],
  );
}

/** The rows the import must replace: a different work, a different point. */
async function seedStagingBaseline(): Promise<void> {
  await pool.query("INSERT INTO bangumi (id, title) VALUES ('old1', 'OLD')");
  await pool.query(
    "INSERT INTO points (id, bangumi_id, name, location)"
    + " VALUES ('op1', 'old1', 'old', ST_SetSRID(ST_MakePoint(1, 1), 4326)::geography)",
  );
  await pool.query("INSERT INTO sessions (id) VALUES (gen_random_uuid()::text)");
  await pool.query(
    "INSERT INTO saved_routes (user_id, title, point_ids) VALUES ('u1', 'seed', ARRAY['pp1'])",
  );
}

async function buildSnapshotSource(day = "2026-08-14"): Promise<ReturnType<typeof fakeSnapshotSource>> {
  const id = "snap-daily-" + day;
  const exported = await exportCandidate(query, `snapshots/${id}/data`);
  const f = fakeSnapshotSource();
  f.setManifest(buildManifest(exported, id, "daily-" + day, day + "T00:00:00Z"));
  for (const object of exported.objects) f.objects().set(object.key, { body: object.body });
  return f;
}

/** Seed production, capture its snapshot, then leave the staging baseline in place. */
async function stagedImportSource(): Promise<ReturnType<typeof fakeSnapshotSource>> {
  await truncateCatalogPool(pool);
  await seedProductionSet();
  const source = await buildSnapshotSource();
  await truncateCatalogPool(pool);
  await seedStagingBaseline();
  return source;
}

async function idsOf(table: string): Promise<string[]> {
  const { rows } = await pool.query(`SELECT id FROM ${table} ORDER BY id`);
  return (rows as { id: string }[]).map((row) => row.id);
}

async function countOf(table: string): Promise<number> {
  const { rows } = await pool.query(`SELECT count(*) AS c FROM ${table}`);
  return Number((rows as { c: string }[])[0]?.c ?? -1);
}

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: planeDatabaseUrl(), connectionTimeoutMillis: 10_000 });
  seam = await openPlanePrisma();
  query = seam.query;
  await truncateCatalogPool(pool);
}, 120_000);

afterAll(async () => {
  await seam.dispose();
  await pool.end();
});

databaseDescribe("import atomic switch (AC4)", () => {
  it("a valid import atomically replaces the staging Catalog", async () => {
    const source = await stagedImportSource();

    expect((await importSnapshot(source.source, query)).status).toBe("imported");

    expect(await idsOf("bangumi")).toEqual(["prod1", "prod2"]);
    expect(await idsOf("points")).toEqual(["pp1"]);
  });

  it("keeps every exported column across the round trip", async () => {
    const source = await stagedImportSource();

    expect((await importSnapshot(source.source, query)).status).toBe("imported");

    const { rows: works } = await pool.query("SELECT title_cn FROM bangumi WHERE id = 'prod1'");
    expect((works as { title_cn: string | null }[])[0]?.title_cn).toBe("幸運星");
    const { rows: points } = await pool.query(
      "SELECT latitude, longitude, episode, time_seconds FROM points WHERE id = 'pp1'",
    );
    expect(points[0]).toEqual({ latitude: 36.1, longitude: 139.6, episode: 3, time_seconds: 42 });
  });

  it("an invalid import performs ZERO activation and returns its validator's reason", async () => {
    const source = await stagedImportSource();
    const before = await idsOf("bangumi");
    const manifest = source.manifest();
    assert(manifest);
    const [first, ...rest] = manifest.objects;
    assert(first);
    source.setManifest({ ...manifest, objects: [{ ...first, hash: "0".repeat(64) }, ...rest] });
    expect(await importSnapshot(source.source, query)).toEqual({
      status: "invalid", reason: "snapshot hash mismatch: snapshots/snap-daily-2026-08-14/data/works.json",
    });

    expect(await idsOf("bangumi")).toEqual(before);
    expect(await idsOf("points")).toEqual(["op1"]);
    expect(await countOf("catalog_runs")).toBe(0);
  });
});

databaseDescribe("staging snapshot versions", () => {
  it("skips a replay, refuses a downgrade and allows a newer snapshot", async () => {
    const current = await stagedImportSource();
    expect((await importSnapshot(current.source, query)).status).toBe("imported");
    const older = await buildSnapshotSource("2026-08-13");
    const newer = await buildSnapshotSource("2026-08-15");
    const tied = await buildSnapshotSource("2026-08-12");
    const manifest = tied.manifest();
    assert(manifest);
    tied.setManifest({ ...manifest, createdAt: "2026-08-14T00:00:00Z" });
    await pool.query("UPDATE bangumi SET title = 'retained' WHERE id = 'prod1'");
    expect((await importSnapshot(current.source, query)).status).toBe("imported");
    expect((await importSnapshot(older.source, query)).status).toBe("invalid");
    expect((await importSnapshot(tied.source, query)).status).toBe("invalid");
    const titles = () => pool.query("SELECT title FROM bangumi WHERE id = 'prod1'");
    expect((await titles()).rows).toEqual([{ title: "retained" }]);
    expect((await importSnapshot(newer.source, query)).status).toBe("imported");
    expect((await titles()).rows).toEqual([{ title: "Lucky Star" }]);
  });

  it("rolls back replacements and version on a database failure before commit", async () => {
    const source = await stagedImportSource();
    const failing: CatalogPrisma = {
      ...query,
      transaction: (fn) => query.transaction(async (tx) => {
        const value = await fn(tx);
        await tx.executor.query(tx.builder.public.bangumi.insert([{ id: "prod1", title: "duplicate" }]).build());
        return value;
      }),
    };
    await expect(importSnapshot(source.source, failing)).rejects.toThrow(/duplicate key|unique constraint/i);
    expect(await idsOf("bangumi")).toEqual(["old1"]);
    expect(await idsOf("points")).toEqual(["op1"]);
    expect(await countOf("catalog_runs")).toBe(0);
    expect((await importSnapshot(source.source, query)).status).toBe("imported");
  });

  it("leaves the baseline intact if the active manifest disappears during import", async () => {
    const source = await stagedImportSource();
    const read = source.source.readObject.bind(source.source);
    source.source.readObject = (key) => {
      source.setManifest(null);
      return read(key);
    };
    expect((await importSnapshot(source.source, query)).status).toBe("invalid");
    expect(await idsOf("bangumi")).toEqual(["old1"]);
    expect(await idsOf("points")).toEqual(["op1"]);
    expect(await countOf("catalog_runs")).toBe(0);
  });
});

databaseDescribe("staging holds public Catalog only (AC6)", () => {
  it("a valid import never writes user-domain records", async () => {
    await truncateCatalogPool(pool);
    await seedProductionSet();
    const source = await buildSnapshotSource();
    await truncateCatalogPool(pool);
    await pool.query("DELETE FROM sessions");
    await pool.query("DELETE FROM saved_routes");

    expect((await importSnapshot(source.source, query)).status).toBe("imported");

    expect(await countOf("sessions")).toBe(0);
    expect(await countOf("saved_routes")).toBe(0);
    expect(await countOf("bangumi")).toBeGreaterThan(0);
  });
});
