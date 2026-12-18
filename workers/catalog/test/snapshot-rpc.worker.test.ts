/**
 * Read-only snapshot RPC surface (issue #1016, AC2) — api test.
 *
 * SnapshotReadEntrypoint is the production Worker's private read-only snapshot
 * service that STAGING calls through a service binding: it reads the current
 * snapshot manifest + objects and exposes NO bucket credential, database
 * access, or mutation method. This proves the read surface over a real
 * R2-backed snapshot, and that the staging adapter binds to it.
 */
import { describe, expect, it } from "vitest";
import { SnapshotReadEntrypoint } from "../src/index";
import { Env } from "../src/index";
import { r2ObjectStore } from "../src/publish/object-store";
import { publishSnapshot } from "../src/publish/snapshot";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { makeSnapshotBucket } from "./fakes/snapshot-bucket";
import { serviceSnapshotSource } from "../src/import/snapshot-source";

function entrypoint(bucket: R2Bucket): SnapshotReadEntrypoint {
  const env: Env = { ENVIRONMENT: "production", SNAPSHOT_BUCKET: bucket };
  return new SnapshotReadEntrypoint({} as unknown as ExecutionContext, env);
}

/**
 * Publish one snapshot for `daily-2026-08-14` into `bucket` and return its
 * immutable snapshot id, so tests build object keys from the attempt that
 * actually activated instead of assuming a date-derived id.
 */
async function seed(bucket: R2Bucket): Promise<string> {
  const query = fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
  const result = await publishSnapshot({ query, store: r2ObjectStore(bucket) }, { sourceRunId: "daily-2026-08-14", createdAt: "2026-08-14T00:00:00Z" });
  if (result.status !== "published") throw new Error("test fixture publish did not activate");
  return result.snapshot.snapshotId;
}

describe("SnapshotReadEntrypoint (AC2)", () => {
  it("reads the current snapshot manifest, read-only", async () => {
    const bucket = makeSnapshotBucket();
    const snapshotId = await seed(bucket);
    const manifest = await entrypoint(bucket).currentManifest();
    expect(manifest?.snapshotId).toBe(snapshotId);
    expect(manifest?.sourceRunId).toBe("daily-2026-08-14");
  });

  it("reads snapshot objects by key", async () => {
    const bucket = makeSnapshotBucket();
    const snapshotId = await seed(bucket);
    const entry = await entrypoint(bucket).readObject(`snapshots/${snapshotId}/data/works.json`);
    expect(entry).not.toBeNull();
    const text = entry ? new TextDecoder().decode(entry.body) : "";
    expect(text).toContain("Lucky Star");
  });

  it("returns null for the manifest when no snapshot bucket is bound", async () => {
    const e = new SnapshotReadEntrypoint({} as unknown as ExecutionContext, { ENVIRONMENT: "production" });
    await expect(e.currentManifest()).resolves.toBeNull();
  });

  it("the staging source adapter wraps the service read surface only", async () => {
    const bucket = makeSnapshotBucket();
    const snapshotId = await seed(bucket);
    const source = serviceSnapshotSource(entrypoint(bucket));
    const manifest = await source.currentManifest();
    const entry = await source.readObject(`snapshots/${snapshotId}/data/works.json`);
    expect(manifest?.sourceRunId).toBe("daily-2026-08-14");
    expect(entry).not.toBeNull();
  });
});
