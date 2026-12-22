/**
 * Micro-blocks gallery — the closed 5-block catalog in one responsive
 * canvas, plus the SchemaRejection stories that prove the fail-closed
 * contract: an unknown kind, an out-of-range choice count, negative minutes,
 * and a raw script-looking string all degrade to plain text. Zero mocks:
 * every story renders real payload fixtures through the real renderer.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { useState, type ReactNode } from "react";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import type { StoryLocale } from "../../../.storybook/storybook-copy";
import { MicroBlockRenderer } from "./MicroBlockRenderer";
import { microBlockStoryLabels, microCopy } from "./stories-copy";

const meta = {
  title: "Washi/MicroBlocks Gallery",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function weatherBlock(l: StoryLocale) {
  return {
    kind: "WeatherRouteCompare",
    firstLabel: microCopy("firstDateLabel", l),
    firstSummary: microCopy("firstWeatherSummary", l),
    secondLabel: microCopy("secondDateLabel", l),
    secondSummary: microCopy("secondWeatherSummary", l),
  } as const;
}

function clarifyChoices(l: StoryLocale) {
  return [
    { id: "shrines", label: microCopy("choiceShrines", l) },
    { id: "river", label: microCopy("choiceRiver", l) },
    { id: "cafe", label: microCopy("choiceCafe", l) },
    { id: "stamps", label: microCopy("choiceStamps", l) },
  ];
}

function clarifyBlock(l: StoryLocale) {
  return { kind: "ClarifyChoiceChips", question: microCopy("clarifyQuestion", l), choices: clarifyChoices(l) } as const;
}

function hoursBlock(l: StoryLocale) {
  return { kind: "PointHoursNotice", pointId: "byodoin", state: "closing_soon", detail: microCopy("hoursDetailClosing", l) } as const;
}

function GallerySection({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-caption font-semibold uppercase tracking-wide text-ink-secondary">{title}</h2>
      {children}
    </section>
  );
}

function resultsBlock(l: StoryLocale) {
  return { kind: "SearchResultPoints", points: [
    { id: "byodoin", name: microCopy("resultSpotByodoin", l) },
    { id: "uji-bridge", name: microCopy("resultSpotUjiBridge", l) },
  ] } as const;
}

function allBlocksOf(l: StoryLocale) {
  return [
    ["WeatherRouteCompare", weatherBlock(l)],
    ["TransitWalkStrip", { kind: "TransitWalkStrip", transitMinutes: 42, walkMinutes: 12 }],
    ["ClarifyChoiceChips", clarifyBlock(l)],
    ["PointHoursNotice", hoursBlock(l)],
    ["SearchResultPoints", resultsBlock(l)],
  ] as const;
}

/* The gallery wires real interactive state into the clarify chips — the
 * same host seam the session runtime uses — so every block renders its
 * operable controls and the play test can press a real chip. */
function GallerySections({ l, labels, selected, setSelected }: Readonly<{ l: StoryLocale; labels: ReturnType<typeof microBlockStoryLabels>; selected: string | undefined; setSelected: (id: string) => void }>) {
  return allBlocksOf(l).map(([title, block]) => (
    <GallerySection key={title} title={title}><MicroBlockRenderer block={block} labels={labels} selectedChoiceId={selected} onSelectChoice={setSelected} onSelectPoint={setSelected} /></GallerySection>
  ));
}

function AllBlocksCanvas({ l }: Readonly<{ l: StoryLocale }>) {
  const [selected, setSelected] = useState<string | undefined>(undefined);
  return <div className="flex max-w-2xl flex-col gap-6 p-4"><GallerySections l={l} labels={microBlockStoryLabels(l)} selected={selected} setSelected={setSelected} /></div>;
}

export const AllBlocks: Story = {
  render: (_args, context) => <AllBlocksCanvas l={storyLocaleOf(context.globals)} />,
  play: async ({ canvasElement, globals }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("WeatherRouteCompare")).toBeVisible();
    await expect(canvas.getAllByRole("button").length).toBeGreaterThanOrEqual(4);
    await expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth + 1);
    const river = canvas.getByRole("button", { name: microCopy("choiceRiver", storyLocaleOf(globals)) });
    await expect(river).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(river);
    await expect(river).toHaveAttribute("aria-pressed", "true");
  },
};

function rejectionOf(block: unknown, l: StoryLocale) {
  return <div className="p-4"><MicroBlockRenderer block={block} fallbackText={microCopy("invalidNotice", l)} labels={microBlockStoryLabels(l)} /></div>;
}

export const SchemaRejectionUnknownKind: Story = {
  name: "SchemaRejection · unknown kind",
  render: (_args, context) => rejectionOf({ kind: "ArbitraryHtml", html: "<b>owned</b>" }, storyLocaleOf(context.globals)),
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    await expect(within(canvasElement).getByText(microCopy("invalidNotice", l))).toBeVisible();
    await expect(within(canvasElement).queryByRole("button")).toBeNull();
  },
};

export const SchemaRejectionChoiceCount: Story = {
  name: "SchemaRejection · out-of-range choices",
  render: (_args, context) => rejectionOf({ kind: "ClarifyChoiceChips", question: "?", choices: [{ id: "only", label: "one" }] }, storyLocaleOf(context.globals)),
  play: async ({ canvasElement, globals }) => {
    await expect(within(canvasElement).getByText(microCopy("invalidNotice", storyLocaleOf(globals)))).toBeVisible();
  },
};

export const SchemaRejectionNegativeMinutes: Story = {
  name: "SchemaRejection · negative minutes",
  render: (_args, context) => rejectionOf({ kind: "TransitWalkStrip", transitMinutes: -5, walkMinutes: 10 }, storyLocaleOf(context.globals)),
  play: async ({ canvasElement, globals }) => {
    await expect(within(canvasElement).getByText(microCopy("invalidNotice", storyLocaleOf(globals)))).toBeVisible();
    await expect(within(canvasElement).queryByText("-5")).toBeNull();
  },
};

/* The hostile string IS the fallback copy here, so the story visually
 * proves what it names: the inert text sits on the page as readable glyphs
 * while no `script` element ever enters the document. */
export const SchemaRejectionScriptString: Story = {
  name: "SchemaRejection · script string stays inert text",
  render: (_args, context) => (
    <div className="p-4"><MicroBlockRenderer block={{ kind: "ArbitraryHtml", html: "<b>owned</b>" }} fallbackText="<script>alert(1)</script>" labels={microBlockStoryLabels(storyLocaleOf(context.globals))} /></div>
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("<script>alert(1)</script>")).toBeVisible();
    await expect(canvasElement.querySelector("script")).toBeNull();
    await expect(within(canvasElement).queryByRole("button")).toBeNull();
  },
};
