import { assert, describe, expect, it } from "vitest";
import { SnapshotReadEntrypoint } from "../src/index";
import { jsonToArrayBuffer } from "../src/publish/bytes";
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
