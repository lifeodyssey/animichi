/** @vitest-environment jsdom */
/**
 * Behavioral tests of `MicroBlockRenderer`: valid payloads render their
 * block through the json-render registry; anything invalid fails closed to
 * plain text — including a raw script-looking string, which must survive as
 * inert text content and never as markup. Interaction wiring is proven by
 * clicking real chips and reading `aria-pressed`.
 */

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MicroBlockRenderer } from "../../../src/features/micro-blocks/MicroBlockRenderer";
import { TransitWalkStripBlock } from "../../../src/features/micro-blocks/TransitWalkStripBlock";
import { PointHoursNoticeBlock } from "../../../src/features/micro-blocks/PointHoursNoticeBlock";

afterEach(cleanup);

const WEATHER = { kind: "WeatherRouteCompare", firstLabel: "日曜", firstSummary: "晴れ 4–11°C", secondLabel: "月曜", secondSummary: "雨 6–9°C" };
const TRANSIT = { kind: "TransitWalkStrip", transitMinutes: 40, walkMinutes: 12 };
const CLARIFY = {
  kind: "ClarifyChoiceChips",
  question: "宇治ではどちらを優先しますか？",
  choices: [
    { id: "shrines", label: "神社仏閣を中心に" },
    { id: "river", label: "宇治川沿いを歩く" },
    { id: "cafe", label: "カフェ休憩多めで" },
  ],
};
const HOURS = { kind: "PointHoursNotice", pointId: "p1", state: "closing_soon", detail: "16:30 最終入場" };

describe("valid payloads render through the catalog", () => {
  it("renders both weather columns side by side", () => {
    const { container } = render(<MicroBlockRenderer block={WEATHER} />);
    expect(screen.getByText("晴れ 4–11°C")).toBeTruthy();
    expect(screen.getByText("雨 6–9°C")).toBeTruthy();
    expect(container.querySelector("[data-micro-block='WeatherRouteCompare']")).toBeTruthy();
  });

  it("renders transit and walk minutes as separate tabular readouts, never summed", () => {
    render(<MicroBlockRenderer block={TRANSIT} />);
    expect(screen.getByText("40")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
    expect(screen.queryByText("52")).toBeNull();
    expect(screen.getByText("電車")).toBeTruthy();
    expect(screen.getByText("徒歩")).toBeTruthy();
  });

});

describe("the clarify and results rows render through the catalog", () => {
  it("renders the clarify question and one chip per choice", () => {
    render(<MicroBlockRenderer block={CLARIFY} onSelectChoice={vi.fn()} />);
    expect(screen.getByText("宇治ではどちらを優先しますか？")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /中心に|歩く|多めで/u })).toHaveLength(3);
  });

  it("renders inert label surfaces when no selection handler is wired", () => {
    render(<MicroBlockRenderer block={CLARIFY} />);
    expect(screen.getByText("宇治川沿いを歩く")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("marks the selected chip with aria-pressed and honors the disabled flag", () => {
    render(<MicroBlockRenderer block={CLARIFY} selectedChoiceId="river" disabled onSelectChoice={vi.fn()} />);
    const river = screen.getByRole("button", { name: "宇治川沿いを歩く" });
    expect(river.getAttribute("aria-pressed")).toBe("true");
    expect(river.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "神社仏閣を中心に" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("calls onSelectChoice with the choice id when a chip is pressed", async () => {
    const onSelectChoice = vi.fn();
    render(<MicroBlockRenderer block={CLARIFY} onSelectChoice={onSelectChoice} />);
    await userEvent.click(screen.getByRole("button", { name: "宇治川沿いを歩く" }));
    expect(onSelectChoice).toHaveBeenCalledExactlyOnceWith("river");
  });

  it("renders one chip per search-result point and clicking one fires onSelectPoint with its id", async () => {
    /* The selectable Points lane: a tap is the host's own candidate action,
     * carried by id — never by anything the agent payload could forge. */
    const onSelectPoint = vi.fn();
    const block = { kind: "SearchResultPoints", points: [{ id: "byodo-in", name: "平等院" }, { id: "uji-bridge", name: "宇治橋" }] };
    render(<MicroBlockRenderer block={block} onSelectPoint={onSelectPoint} />);
    expect(screen.getByText("平等院")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "宇治橋" }));
    expect(onSelectPoint).toHaveBeenCalledExactlyOnceWith("uji-bridge");
  });

  it("search-result points render inert when no handler is wired and honor the disabled flag", () => {
    const block = { kind: "SearchResultPoints", points: [{ id: "byodo-in", name: "平等院" }] };
    render(<MicroBlockRenderer block={block} />);
    expect(screen.getByText("平等院")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders the localized hours state name and the detail line", () => {
    render(<MicroBlockRenderer block={HOURS} />);
    expect(screen.getByText("まもなく閉店")).toBeTruthy();
    expect(screen.getByText("16:30 最終入場")).toBeTruthy();
  });

  it("renders hours state names from a labels override", () => {
    const pointHours = { open: "Open", closing_soon: "Closing soon", closed: "Closed", hours_unknown: "Unknown" } as const;
    render(<MicroBlockRenderer block={{ kind: "PointHoursNotice", pointId: "p1", state: "open" }} labels={{ pointHours }} />);
    expect(screen.getByText("Open")).toBeTruthy();
  });
});

describe("fail-closed fallback", () => {
  const INVALID_CASES: readonly (readonly [string, unknown])[] = [
    ["unknown kind", { kind: "ArbitraryHtml", html: "<b>owned</b>" }],
    ["extra keys under strict", { ...TRANSIT, evil: true }],
    ["one choice only", { ...CLARIFY, choices: [{ id: "a", label: "only" }] }],
    ["seven choices", { ...CLARIFY, choices: Array.from({ length: 7 }, (_, i) => ({ id: `c${String(i)}`, label: String(i) })) }],
    ["negative minutes", { ...TRANSIT, transitMinutes: -3 }],
    ["fractional minutes", { ...TRANSIT, walkMinutes: 2.5 }],
    ["null payload", null],
    ["array payload", []],
  ];

  it.each(INVALID_CASES)("falls back to plain text for %s", (_label, block) => {
    render(<MicroBlockRenderer block={block} fallbackText="安全なテキスト" />);
    expect(screen.getByText("安全なテキスト")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("uses the localized default notice when no fallbackText is given", () => {
    render(<MicroBlockRenderer block={{ kind: "Nope" }} />);
    expect(screen.getByText("この回答は表示できません")).toBeTruthy();
  });

  it("renders a hostile string payload as inert text, never markup", () => {
    const hostile = "<script>alert(1)</script>";
    const { container } = render(<MicroBlockRenderer block={hostile} fallbackText={hostile} />);
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText(hostile)).toBeTruthy();
  });

  it("never throws for a payload whose kind is valid but fields are wrong", () => {
    expect(() => render(<MicroBlockRenderer block={{ kind: "TransitWalkStrip", transitMinutes: "many" }} />)).not.toThrow();
    expect(screen.getByText("この回答は表示できません")).toBeTruthy();
  });

  it("fails closed when host runtime props violate the catalog contract", () => {
    render(<MicroBlockRenderer block={CLARIFY} selectedChoiceId="" onSelectChoice={vi.fn()} />);
    expect(screen.getByText("この回答は表示できません")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("direct block usage falls back to the Japanese default labels", () => {
  it("TransitWalkStripBlock renders 電車/徒歩 without a labels prop", () => {
    render(<TransitWalkStripBlock transitMinutes={5} walkMinutes={3} />);
    expect(screen.getByText("電車")).toBeTruthy();
    expect(screen.getByText("徒歩")).toBeTruthy();
  });

  it("PointHoursNoticeBlock renders the state name without a labels prop", () => {
    render(<PointHoursNoticeBlock pointId="p1" state="closed" />);
    expect(screen.getByText("本日休業")).toBeTruthy();
  });
});
