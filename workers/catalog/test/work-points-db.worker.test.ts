import { describe, expect, it } from "vitest";
import { workPointsDb } from "../src/adapters/inbound/http/work-points";
import { countingCatalogPrisma, fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { PUBLISHED } from "./work-points.fixtures";

/**
 * The `workPointsDb` production binding (#1630).
 *
 * The factory used to take TWO seams — the published-points reader on Prisma
 * and the ingest on Drizzle — because the migration was mid-flight. Both sides
 * are plans off this request's runtime now, so the binding has ONE seam, and
 * what these cases pin is exactly that: the read and the ingest both spend
 * statements on the runtime the caller handed in.
 */

describe("workPointsDb production binding", () => {
  it("binds the published-row reader to this request's runtime", async () => {
    const counter = countingCatalogPrisma([PUBLISHED]);

    await expect(workPointsDb(counter.query).pointsForBangumi("115908"))
      .resolves.toEqual([PUBLISHED]);
    expect(counter.statements()).toBe(1);
  });

  it("binds the ingest to the same runtime, not to a second construction site", async () => {
    const counter = countingCatalogPrisma();

    await workPointsDb(counter.query).ingest.ensurePending("115908");

    // The park states the guarded claim as its two statements: UPDATE the row
    // when it is claimable, else INSERT it.
    expect(counter.statements()).toBe(2);
  });

  it("reads the stored preview from the work's own raw answer: its first ten points it can place", async () => {
    const placed = (index: number) => ({ id: `p${String(index)}`, name: "宇治橋", geo: [34.8 + index / 1000, 135.8] });
    const answer = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(placed);
    const unplaced = { id: "unplaced", name: "平等院" };
    const query = fakeCatalogPrisma([{ payload: [answer[0], unplaced, ...answer.slice(1)] }]);

    const preview = await workPointsDb(query).storedPreview("115908");

    expect(preview?.points.map((point) => point.id)).toEqual(answer.slice(0, 10).map((point) => point.id));
  });

  it("reads the stored preview as none when no answer is on record", async () => {
    const query = fakeCatalogPrisma([]);

    await expect(workPointsDb(query).storedPreview("115908")).resolves.toBeNull();
  });

  it("reads an answer whose every point lacks a position as an empty preview, not as none", async () => {
    const query = fakeCatalogPrisma([{ payload: [{ id: "p1", name: "宇治橋" }, { id: "p2", name: "平等院", geo: ["", ""] }] }]);

    await expect(workPointsDb(query).storedPreview("115908")).resolves.toEqual({ bangumiId: "115908", points: [] });
  });
});
