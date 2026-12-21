/**
 * Micro-blocks gallery — the closed 4-block catalog in one responsive
 * canvas, plus the SchemaRejection stories that prove the fail-closed
 * contract: an unknown kind, an out-of-range choice count, negative minutes,
 * and a raw script-looking string all degrade to plain text. Zero mocks:
 * every story renders real payload fixtures through the real renderer.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import type { ReactNode } from "react";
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

function allBlocksOf(l: StoryLocale) {
  return [
    ["WeatherRouteCompare", weatherBlock(l)],
    ["TransitWalkStrip", { kind: "TransitWalkStrip", transitMinutes: 42, walkMinutes: 12 }],
    ["ClarifyChoiceChips", clarifyBlock(l)],
    ["PointHoursNotice", hoursBlock(l)],
  ] as const;
}

function AllBlocksCanvas({ l }: Readonly<{ l: StoryLocale }>) {
  const labels = microBlockStoryLabels(l);
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {allBlocksOf(l).map(([title, block]) => (
        <GallerySection key={title} title={title}><MicroBlockRenderer block={block} labels={labels} /></GallerySection>
      ))}
    </div>
  );
}

export const AllBlocks: Story = {
  render: (_args, context) => <AllBlocksCanvas l={storyLocaleOf(context.globals)} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("WeatherRouteCompare")).toBeVisible();
    await expect(canvas.getAllByRole("button").length).toBeGreaterThanOrEqual(4);
    await expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth + 1);
  },
};

function rejectionOf(block: unknown, l: StoryLocale) {
  return <MicroBlockRenderer block={block} fallbackText={microCopy("invalidNotice", l)} labels={microBlockStoryLabels(l)} />;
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

export const SchemaRejectionScriptString: Story = {
  name: "SchemaRejection · script string stays inert text",
  render: (_args, context) => rejectionOf("<script>alert(1)</script>", storyLocaleOf(context.globals)),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("script")).toBeNull();
    await expect(within(canvasElement).queryByRole("button")).toBeNull();
  },
};
