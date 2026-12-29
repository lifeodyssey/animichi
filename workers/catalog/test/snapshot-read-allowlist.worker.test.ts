import { assert, describe, expect, it, vi } from "vitest";
import { SnapshotReadEntrypoint } from "../src/index";
import { jsonToArrayBuffer, textToArrayBuffer } from "../src/publish/bytes";
import type { SnapshotManifest } from "../src/publish/manifest";
import { POINTER_KEY } from "../src/publish/pointer";
import { manifestKey } from "../src/publish/snapshot-store";
import { makeSnapshotBucket, publishTwoSnapshots } from "./fakes/snapshot-bucket";

function reader(bucket?: R2Bucket) {
  return new SnapshotReadEntrypoint({} as ExecutionContext, { ENVIRONMENT: "production", SNAPSHOT_BUCKET: bucket });
}

describe("production snapshot read allowlist", () => {
  it("returns all six active objects, but no retained object, pointer or manifest", async () => {
    const bucket = makeSnapshotBucket();
    const { firstId, secondId } = await publishTwoSnapshots(bucket);
    const rpc = reader(bucket);
    const manifest = await rpc.currentManifest();
    expect(manifest?.snapshotId).toBe(secondId);
    expect(manifest?.objects).toHaveLength(6);
    for (const kind of ["works", "points", "aliases", "series", "provenance", "media"]) {
      const active = await rpc.readObject(`snapshots/${secondId}/data/${kind}.json`);
      expect(active?.body).toBeInstanceOf(ArrayBuffer);
      await expect(rpc.readObject(`snapshots/${firstId}/data/${kind}.json`)).resolves.toBeNull();
    }
    await expect(rpc.readObject(POINTER_KEY)).resolves.toBeNull();
    await expect(rpc.readObject(manifestKey(secondId))).resolves.toBeNull();
  });

  it.each(["raw/work", "leases/id", "limits/hour", "pointer/current", "gone/id", "../raw/work", "data/extra.json"])(
    "denies an existing %s even if a manifest lists it", async (key) => {
      const bucket = makeSnapshotBucket();
      const { secondId } = await publishTwoSnapshots(bucket);
      const rpc = reader(bucket);
      const manifest = await rpc.currentManifest();
      assert(manifest);
      const [first, ...rest] = manifest.objects;
      assert(first);
      await bucket.put(key, jsonToArrayBuffer(["private"]));
      await expect(rpc.readObject(key)).resolves.toBeNull();
      const objects = [{ ...first, key }, ...rest];
      await bucket.put(manifestKey(secondId), jsonToArrayBuffer({ ...manifest, objects }));
      await expect(rpc.readObject(key)).resolves.toBeNull();
      await expect(rpc.currentManifest()).resolves.toBeNull();
    },
  );
});

async function corruptManifest(change: (manifest: SnapshotManifest) => unknown) {
  const bucket = makeSnapshotBucket();
  const { secondId } = await publishTwoSnapshots(bucket);
  const rpc = reader(bucket);
  const manifest = await rpc.currentManifest();
  assert(manifest);
  await bucket.put(manifestKey(secondId), jsonToArrayBuffer(change(manifest)));
  await expect(rpc.currentManifest()).resolves.toBeNull();
  await expect(rpc.readObject(`snapshots/${secondId}/data/works.json`)).resolves.toBeNull();
}

describe("a malformed manifest closes the whole read surface", () => {
  it.each([
    { schemaVersion: 1 }, { extra: "field" }, { createdAt: 1 }, { createdAt: "2026-02-29T00:00:00Z" },
    { createdAt: "2026-08-14T24:00:00Z" }, { createdAt: "" }, { createdAt: "2026-08-14" },
    { snapshotId: "snap-a%20b" }, { snapshotId: "snap-b c" }, { snapshotId: 12 },
    { sourceRunId: null }, { sourceRunId: "" }, { sourceRunId: " " }, { objects: null },
    { compatibility: null }, { compatibility: { min: "1", max: "2" } },
    { compatibility: { min: "1", max: "1", extra: 0 } }, { objects: {} }, { counts: [] },
  ])("refuses metadata %j", async (patch) => {
    await corruptManifest((manifest) => ({ ...manifest, ...patch }));
  });

  it.each([
    { sizeBytes: -1 }, { sizeBytes: 0 }, { sizeBytes: Number.MAX_SAFE_INTEGER + 1 }, { sizeBytes: 1.5 },
    { hash: "0".repeat(63) }, { hash: "A".repeat(64) }, { hash: 1 }, { extra: "ignored" }, { kind: "private" },
  ])("rejects a bad descriptor even for a different object %j", async (patch) => {
    await corruptManifest((manifest) => {
      const objects = [...manifest.objects];
      const last = objects.pop();
      return { ...manifest, objects: [...objects, { ...last, ...patch }] };
    });
  });

  it.each([{ works: -1 }, { works: 0.5 }, { points: "0" }, { works: 2 ** 53 }, { media: undefined }, { raw: 0 }])(
    "rejects inconsistent counts %j", async (patch) => {
      await corruptManifest((manifest) => ({ ...manifest, counts: { ...manifest.counts, ...patch } }));
    },
  );
});

describe("snapshot read failures", () => {
  it("rejects primitive descriptors and non-record manifests", async () => {
    await corruptManifest((manifest) => ({ ...manifest, objects: [...manifest.objects.slice(0, 5), null] }));
    await corruptManifest(() => []);
    await corruptManifest(() => null);
  });

  it("rejects malformed JSON without exposing retained bytes", async () => {
    const bucket = makeSnapshotBucket();
    const { secondId } = await publishTwoSnapshots(bucket);
    await bucket.put(manifestKey(secondId), textToArrayBuffer("{"));
    await expect(reader(bucket).currentManifest()).resolves.toBeNull();
    await expect(reader(bucket).readObject(`snapshots/${secondId}/data/works.json`)).resolves.toBeNull();
  });

  it("does not hide a storage outage as a malformed snapshot", async () => {
    const bucket = makeSnapshotBucket();
    vi.spyOn(bucket, "get").mockRejectedValue(new Error("storage unavailable"));
    await expect(reader(bucket).currentManifest()).rejects.toThrow("storage unavailable");
  });
});

describe("active snapshot identity", () => {
  it("rechecks the pointer on each call and refuses mismatched manifest IDs", async () => {
    const bucket = makeSnapshotBucket();
    const { firstId, secondId } = await publishTwoSnapshots(bucket);
    const rpc = reader(bucket);
    const manifest = await rpc.currentManifest();
    assert(manifest);
    const key = `snapshots/${secondId}/data/works.json`;
    await expect(rpc.readObject(key)).resolves.not.toBeNull();
    await bucket.put(POINTER_KEY, jsonToArrayBuffer({ current: firstId }));
    await expect(rpc.readObject(key)).resolves.toBeNull();
    await bucket.put(manifestKey(firstId), jsonToArrayBuffer(manifest));
    await expect(rpc.currentManifest()).resolves.toBeNull();
    await expect(rpc.readObject(key)).resolves.toBeNull();
  });

  it("rejects swapped kinds, duplicates and traversal in the active ID", async () => {
    const bucket = makeSnapshotBucket();
    const { secondId } = await publishTwoSnapshots(bucket);
    const rpc = reader(bucket);
    const manifest = await rpc.currentManifest();
    assert(manifest);
    const [works, points, ...rest] = manifest.objects;
    assert(works);
    assert(points);
    const swapped = [{ ...works, key: points.key }, { ...points, key: works.key }, ...rest];
    await bucket.put(manifestKey(secondId), jsonToArrayBuffer({ ...manifest, objects: swapped }));
    await expect(rpc.readObject(works.key)).resolves.toBeNull();
    await bucket.put(manifestKey(secondId), jsonToArrayBuffer({ ...manifest, objects: [works, works, ...rest] }));
    await expect(rpc.readObject(works.key)).resolves.toBeNull();
    await bucket.put(POINTER_KEY, jsonToArrayBuffer({ current: "../raw" }));
    await bucket.put(manifestKey("../raw"), jsonToArrayBuffer({ ...manifest, snapshotId: "../raw" }));
    await expect(rpc.currentManifest()).resolves.toBeNull();
  });

  it("has nothing to read without a bucket, pointer or manifest", async () => {
    const bucket = makeSnapshotBucket();
    await expect(reader().readObject("raw/work")).resolves.toBeNull();
    await expect(reader(bucket).readObject("raw/work")).resolves.toBeNull();
    await bucket.put(POINTER_KEY, jsonToArrayBuffer({ current: "snap-missing" }));
    await expect(reader(bucket).currentManifest()).resolves.toBeNull();
  });
});
