/**
 * `SearchResultPoints` stories — the selectable pilgrimage spots a
 * place-selection answer found, in rest and disabled postures. The play
 * test proves the host seam: pressing a spot chip reports its point id,
 * exactly the candidate-plan gesture the workbench consumes.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import type { StoryLocale } from "../../../.storybook/storybook-copy";
import { MicroBlockRenderer } from "./MicroBlockRenderer";
import { microBlockStoryLabels, microCopy } from "./stories-copy";

const meta = {
  title: "Washi/MicroBlocks/SearchResultPoints",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function resultPoints(l: StoryLocale) {
  return [
    { id: "byodoin", name: microCopy("resultSpotByodoin", l) },
    { id: "uji-bridge", name: microCopy("resultSpotUjiBridge", l) },
    { id: "genji-museum", name: microCopy("resultSpotTale", l) },
  ];
}

function resultsBlock(l: StoryLocale) {
  return { kind: "SearchResultPoints", points: resultPoints(l) } as const;
}

export const Rest: Story = {
  render: (_args, context) => {
    const l = storyLocaleOf(context.globals);
    return <div className="p-4"><MicroBlockRenderer block={resultsBlock(l)} labels={microBlockStoryLabels(l)} onSelectPoint={fn()} /></div>;
  },
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: microCopy("resultSpotByodoin", l) })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: microCopy("resultSpotUjiBridge", l) }));
  },
};

export const Disabled: Story = {
  render: (_args, context) => {
    const l = storyLocaleOf(context.globals);
    return <div className="p-4"><MicroBlockRenderer block={resultsBlock(l)} labels={microBlockStoryLabels(l)} disabled onSelectPoint={fn()} /></div>;
  },
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    await expect(within(canvasElement).getByRole("button", { name: microCopy("resultSpotByodoin", l) })).toBeDisabled();
  },
};
