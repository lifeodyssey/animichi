/**
 * Boundary validation behavior of the micro-block lib: the contract schema
 * decides what may render, and `microBlockSpecOf` maps every validated
 * payload field into the spec exactly once. These tests pin the fail-closed
 * contract the renderer relies on — any regression here is a rendering
 * regression upstream.
 */

import { describe, expect, it } from "vitest";
import { MicroBlockSchema } from "@animichi/contract";
import { microBlockSpecOf, validateMicroBlockSpec } from "../../../src/features/micro-blocks/lib/micro-block-spec";
import { pointHoursTone } from "../../../src/features/micro-blocks/lib/point-hours";
import { microBlockLabels, DEFAULT_MICRO_BLOCK_LABELS } from "../../../src/features/micro-blocks/lib/labels";

const VALID_WEATHER = { kind: "WeatherRouteCompare", firstLabel: "日曜", firstSummary: "晴れ", secondLabel: "月曜", secondSummary: "雨" } as const;
const VALID_TRANSIT = { kind: "TransitWalkStrip", transitMinutes: 40, walkMinutes: 12 } as const;
const VALID_CLARIFY = { kind: "ClarifyChoiceChips", question: "どちら？", choices: [{ id: "a", label: "神社" }, { id: "b", label: "川沿い" }] } as const;
const VALID_HOURS = { kind: "PointHoursNotice", pointId: "p1", state: "closing_soon", detail: "16:30 最終入場" } as const;
const VALID_RESULTS = { kind: "SearchResultPoints", points: [{ id: "p1", name: "平等院" }] } as const;

describe("MicroBlockSchema boundary", () => {
  it("accepts one payload of each of the five kinds", () => {
    for (const block of [VALID_WEATHER, VALID_TRANSIT, VALID_CLARIFY, VALID_HOURS, VALID_RESULTS]) {
      expect(MicroBlockSchema.safeParse(block).success).toBe(true);
    }
  });

  it("rejects an unknown kind", () => {
    expect(MicroBlockSchema.safeParse({ kind: "ArbitraryHtml", html: "<b>x</b>" }).success).toBe(false);
  });

  it("rejects extra keys under .strict()", () => {
    expect(MicroBlockSchema.safeParse({ ...VALID_TRANSIT, evil: "<script>" }).success).toBe(false);
  });

  it("rejects out-of-range choice counts", () => {
    const one = { ...VALID_CLARIFY, choices: [{ id: "a", label: "only" }] };
    const seven = { ...VALID_CLARIFY, choices: Array.from({ length: 7 }, (_, i) => ({ id: `c${String(i)}`, label: `c${String(i)}` })) };
    expect(MicroBlockSchema.safeParse(one).success).toBe(false);
    expect(MicroBlockSchema.safeParse(seven).success).toBe(false);
  });

  it("rejects negative and fractional minutes", () => {
    expect(MicroBlockSchema.safeParse({ ...VALID_TRANSIT, transitMinutes: -1 }).success).toBe(false);
    expect(MicroBlockSchema.safeParse({ ...VALID_TRANSIT, walkMinutes: 1.5 }).success).toBe(false);
  });
});

describe("microBlockSpecOf", () => {
  it("maps every validated payload field into spec props, kind into the element type", () => {
    const parsed = MicroBlockSchema.parse(VALID_WEATHER);
    const spec = microBlockSpecOf(parsed);
    expect(spec.root).toBe("micro-block");
    expect(spec.elements["micro-block"]).toMatchObject({ type: "WeatherRouteCompare", props: { firstLabel: "日曜", secondSummary: "雨" }, children: [] });
    expect(spec.elements["micro-block"]?.props).not.toHaveProperty("kind");
  });

  it("the clarification revision rides the spec props when present and stays absent when not", () => {
    const withId = MicroBlockSchema.parse({ ...VALID_CLARIFY, clarificationId: 7 });
    expect(microBlockSpecOf(withId).elements["micro-block"]?.props).toMatchObject({ clarificationId: 7 });
    const without = MicroBlockSchema.parse(VALID_CLARIFY);
    expect(microBlockSpecOf(without).elements["micro-block"]?.props).not.toHaveProperty("clarificationId");
  });

  it("rejects a search-results row with an empty points array", () => {
    expect(MicroBlockSchema.safeParse({ kind: "SearchResultPoints", points: [] }).success).toBe(false);
  });

  it("produces catalog-valid specs for all five kinds", () => {
    for (const block of [VALID_WEATHER, VALID_TRANSIT, VALID_CLARIFY, VALID_HOURS, VALID_RESULTS]) {
      expect(validateMicroBlockSpec(microBlockSpecOf(MicroBlockSchema.parse(block)))).toBe(true);
    }
  });

  it("threads runtime interaction props into the clarify spec and still validates", () => {
    const parsed = MicroBlockSchema.parse(VALID_CLARIFY);
    const onSelectChoice = (choiceId: string) => void choiceId;
    const spec = microBlockSpecOf(parsed, { selectedChoiceId: "a", disabled: true, onSelectChoice });
    const entry = spec.elements["micro-block"];
    if (entry === undefined) throw new Error("missing micro-block element");
    const props: Record<string, unknown> = entry.props;
    expect(props.selectedChoiceId).toBe("a");
    expect(props.disabled).toBe(true);
    expect(props.onSelectChoice).toBe(onSelectChoice);
    expect(validateMicroBlockSpec(spec)).toBe(true);
  });
});

describe("pointHoursTone", () => {
  it("maps the four states onto the semantic badge tones", () => {
    expect(pointHoursTone("open")).toBe("positive");
    expect(pointHoursTone("closing_soon")).toBe("warning");
    expect(pointHoursTone("closed")).toBe("negative");
    expect(pointHoursTone("hours_unknown")).toBe("neutral");
  });
});

describe("microBlockLabels", () => {
  it("returns the Japanese defaults when no overrides are given", () => {
    expect(microBlockLabels()).toBe(DEFAULT_MICRO_BLOCK_LABELS);
    expect(microBlockLabels(undefined)).toBe(DEFAULT_MICRO_BLOCK_LABELS);
  });

  it("merges partial overrides over the defaults", () => {
    const merged = microBlockLabels({ transitUnit: "train", invalidBlockNotice: "hidden" });
    expect(merged.transitUnit).toBe("train");
    expect(merged.walkUnit).toBe("徒歩");
    expect(merged.pointHours).toBe(DEFAULT_MICRO_BLOCK_LABELS.pointHours);
  });

  it("lets a locale replace the point-hours names wholesale", () => {
    const pointHours = { open: "Open", closing_soon: "Closing soon", closed: "Closed", hours_unknown: "Unknown" } as const;
    expect(microBlockLabels({ pointHours }).pointHours).toBe(pointHours);
  });
});
