/**
 * SUT: the launch candidate validation in `src/publish/launch-validation.ts` —
 * the fill's guarantees over all six exported object kinds: launch works with
 * publishable points, no missing or empty kind, no dangling work or point
 * reference in any kind, and no exported work missing its provenance.
 */
import { describe, expect, it } from "vitest";
import { LAUNCH_WORK_IDS } from "../src/ingest/launch-works";
import { launchValidation } from "../src/scheduled/launch-catalog";
import { EXPORTED_TABLES, type CandidateExport, type ExportKind } from "../src/publish/candidate-export";

function encode(rows: readonly unknown[]): ArrayBuffer {
  return new TextEncoder().encode(JSON.stringify(rows)).buffer as ArrayBuffer;
}

/** The work and point baseline rows: every launch work with one point of its own. */
function baselineWorksAndPoints(): Pick<Record<ExportKind, readonly unknown[]>, "works" | "points"> {
  return {
    works: LAUNCH_WORK_IDS.map((id) => ({ id })),
    points: LAUNCH_WORK_IDS.map((id) => ({ id: "pt-" + id, bangumiId: id })),
  };
}

/** The valid baseline rows: the works and points plus their evidence in every other kind. */
function baselineKinds(): Record<ExportKind, readonly unknown[]> {
  return {
    ...baselineWorksAndPoints(),
    aliases: LAUNCH_WORK_IDS.slice(0, 1).map((id) => ({ bangumiId: id, alias: "a" })),
    series: [{ fromBangumiId: "160209", toBangumiId: "259", relation: "sequel" }],
    provenance: LAUNCH_WORK_IDS.map((id) => ({ scope: "work", entityId: id, workId: id }))
      .concat([{ scope: "point", entityId: "pt-160209", workId: "160209" }]),
    media: [{ pointId: "pt-160209", r2Key: "k" }],
  };
}

/** A minimal valid candidate over the baseline rows, with per-kind overrides. */
function candidate(overrides: Partial<Record<ExportKind, readonly unknown[]>>): CandidateExport {
  const kinds = { ...baselineKinds(), ...overrides };
  const objects = (Object.entries(kinds) as [ExportKind, readonly unknown[]][]).map(([kind, rows]) => ({
    kind, key: "p/" + kind + ".json", body: encode(rows), hash: "h", sizeBytes: 1,
  }));
  return { objects, counts: { works: 0, points: 0, aliases: 0, series: 0, provenance: 0, media: 0 }, exportedTables: EXPORTED_TABLES };
}

describe("launch validation: the fill's presence guarantees", () => {
  it("accepts a candidate carrying every launch work with publishable points", async () => {
    await expect(launchValidation(candidate({}))).resolves.toEqual({ valid: true });
  });

  it("refuses a candidate missing a launch work", async () => {
    const works = LAUNCH_WORK_IDS.slice(1).map((id) => ({ id }));
    const verdict = await launchValidation(candidate({ works }));
    expect(verdict).toEqual({ valid: false, reason: "launch work missing from candidate: 160209" });
  });

  it("refuses a candidate whose launch work has no publishable point", async () => {
    const points = LAUNCH_WORK_IDS.slice(1).map((id, index) => ({ id: "pt-x" + String(index), bangumiId: id }));
    const verdict = await launchValidation(candidate({ points }));
    expect(verdict).toEqual({ valid: false, reason: "launch work carries no publishable point in candidate: 160209" });
  });

  it("refuses a candidate missing an object kind", async () => {
    const export_ = candidate({});
    const objects = export_.objects.filter((object) => object.kind !== "series");
    const verdict = await launchValidation({ ...export_, objects });
    expect(verdict).toEqual({ valid: false, reason: "candidate missing object kinds: series" });
  });

  it("refuses a candidate with an empty provenance object", async () => {
    const verdict = await launchValidation(candidate({ provenance: [] }));
    expect(verdict).toEqual({ valid: false, reason: "candidate carries an empty provenance object" });
  });

  it("accepts an empty media object — the fill ingests no thumbnails", async () => {
    await expect(launchValidation(candidate({ media: [] }))).resolves.toEqual({ valid: true });
  });

});

describe("launch validation: referential integrity across all six kinds", () => {
  it("refuses a candidate whose point references an unexported work", async () => {
    const points = LAUNCH_WORK_IDS.map((id, index) => ({ id: "pt-" + String(index), bangumiId: id }))
      .concat([{ id: "pt-stray", bangumiId: "999999" }]);
    const verdict = await launchValidation(candidate({ points }));
    expect(verdict).toEqual({ valid: false, reason: "point references unexported work: 999999" });
  });

  it("refuses a candidate whose alias references an unexported work", async () => {
    const verdict = await launchValidation(candidate({ aliases: [{ bangumiId: "999999", alias: "x" }] }));
    expect(verdict).toEqual({ valid: false, reason: "alias references unexported work: 999999" });
  });

  it("refuses a candidate whose series edge endpoint is unexported", async () => {
    const series = [{ fromBangumiId: LAUNCH_WORK_IDS[0], toBangumiId: "999999", relation: "sequel" }];
    const verdict = await launchValidation(candidate({ series }));
    expect(verdict).toEqual({ valid: false, reason: "series edge references unexported work: 999999" });
  });

  it("refuses a candidate whose media references an unexported point", async () => {
    const verdict = await launchValidation(candidate({ media: [{ pointId: "pt-gone", r2Key: "k" }] }));
    expect(verdict).toEqual({ valid: false, reason: "media references unexported point: pt-gone" });
  });

  it("refuses a candidate whose point-scope provenance references an unexported point", async () => {
    const provenance = LAUNCH_WORK_IDS.map((id) => ({ scope: "work", entityId: id, workId: id }))
      .concat([{ scope: "point", entityId: "z-extra", workId: "160209" }]);
    const verdict = await launchValidation(candidate({ provenance }));
    expect(verdict).toEqual({ valid: false, reason: "provenance references unexported point: z-extra" });
  });

  it("refuses a candidate whose provenance references an unexported work", async () => {
    const provenance = LAUNCH_WORK_IDS.map((id) => ({ scope: "work", entityId: id, workId: id }))
      .concat([{ scope: "work", entityId: "999999", workId: "999999" }]);
    const verdict = await launchValidation(candidate({ provenance }));
    expect(verdict).toEqual({ valid: false, reason: "provenance references unexported work: 999999" });
  });

  it("refuses a candidate whose exported work carries no work-scope provenance", async () => {
    const provenance = LAUNCH_WORK_IDS.slice(1).map((id) => ({ scope: "work", entityId: id, workId: id }));
    const verdict = await launchValidation(candidate({ provenance }));
    expect(verdict).toEqual({ valid: false, reason: "work carries no work-scope provenance in candidate: 160209" });
  });
});
