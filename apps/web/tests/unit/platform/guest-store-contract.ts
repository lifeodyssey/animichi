import { describe, expect, it } from "vitest";
import type { GuestStorePort, OfflineCheckInEntry } from "../../../src/platform/ports";

const DRAFT = {
  draftId: "draft-1",
  createdAt: "2026-12-20T00:00:00.000Z",
  pointIds: ["a", "b"],
  clustersJson: "[{\"groupId\":\"a\"}]",
};

const ENTRY_ONE: OfflineCheckInEntry = {
  entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T01:00:00.000Z", photoKey: "photo-1", note: "arrived",
};
const ENTRY_TWO: OfflineCheckInEntry = {
  entryId: "e-2", pointId: "b", checkedInAt: "2026-12-20T02:00:00.000Z", photoKey: undefined, note: undefined,
};

/** The shared GuestStorePort behavioral contract every adapter must pass. */
export function defineGuestStoreContract(name: string, create: () => GuestStorePort | Promise<GuestStorePort>): void {
  describe(`${name} — GuestStorePort conformance`, () => {
    it("round-trips one draft and clears it", async () => {
      const store = await create();
      expect(await store.readDraft()).toBeUndefined();
      await store.writeDraft(DRAFT);
      expect(await store.readDraft()).toEqual(DRAFT);
      await store.clearDraft();
      expect(await store.readDraft()).toBeUndefined();
    });

    it("rejects an aborted draft write and keeps the previous draft intact", async () => {
      const store = await create();
      await store.writeDraft(DRAFT);
      const controller = new AbortController();
      controller.abort();
      await expect(store.writeDraft({ ...DRAFT, draftId: "draft-2" }, { signal: controller.signal }))
        .rejects.toMatchObject({ name: "AbortError" });
      expect(await store.readDraft()).toEqual(DRAFT);
    });

    it("appends check-ins idempotently by entryId and preserves recorded order", async () => {
      const store = await create();
      await store.appendCheckIn(ENTRY_ONE);
      await store.appendCheckIn(ENTRY_TWO);
      await store.appendCheckIn(ENTRY_ONE);
      expect(await store.readCheckInOutbox()).toEqual([ENTRY_ONE, ENTRY_TWO]);
    });

    it("drops selected check-ins and keeps the rest", async () => {
      const store = await create();
      await store.appendCheckIn(ENTRY_ONE);
      await store.appendCheckIn(ENTRY_TWO);
      await store.dropCheckIns(["e-1"]);
      expect(await store.readCheckInOutbox()).toEqual([ENTRY_TWO]);
    });
  });
}
