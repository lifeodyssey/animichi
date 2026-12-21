/**
 * `ClarifyChoiceChips` stories — the clarification row in rest, selected,
 * and disabled postures. The interaction play test proves the callback
 * wiring: pressing a chip reports its id, exactly the host gesture the
 * session runtime consumes.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { useState } from "react";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import type { StoryLocale } from "../../../.storybook/storybook-copy";
import { MicroBlockRenderer } from "./MicroBlockRenderer";
import { microBlockStoryLabels, microCopy } from "./stories-copy";

const meta = {
  title: "Washi/MicroBlocks/ClarifyChoiceChips",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function clarifyChoices(l: StoryLocale) {
  return [
    { id: "shrines", label: microCopy("choiceShrines", l) },
    { id: "river", label: microCopy("choiceRiver", l) },
    { id: "cafe", label: microCopy("choiceCafe", l) },
  ];
}

function clarifyBlock(l: StoryLocale) {
  return { kind: "ClarifyChoiceChips", question: microCopy("clarifyQuestion", l), choices: clarifyChoices(l) } as const;
}

export const Rest: Story = {
  render: (_args, context) => {
    const l = storyLocaleOf(context.globals);
    return <MicroBlockRenderer labels={microBlockStoryLabels(l)} block={clarifyBlock(l)} onSelectChoice={fn()} />;
  },
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    await expect(within(canvasElement).getByText(microCopy("clarifyQuestion", l))).toBeVisible();
    await expect(within(canvasElement).getAllByRole("button")).toHaveLength(3);
  },
};

function InteractiveChips({ l }: Readonly<{ l: StoryLocale }>) {
  const [selected, setSelected] = useState<string | undefined>(undefined);
  return <MicroBlockRenderer labels={microBlockStoryLabels(l)} block={clarifyBlock(l)} selectedChoiceId={selected} onSelectChoice={setSelected} />;
}

export const Interactive: Story = {
  render: (_args, context) => <InteractiveChips l={storyLocaleOf(context.globals)} />,
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const river = within(canvasElement).getByRole("button", { name: microCopy("choiceRiver", l) });
    await expect(river).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(river);
    await expect(river).toHaveAttribute("aria-pressed", "true");
  },
};

export const Disabled: Story = {
  render: (_args, context) => {
    const l = storyLocaleOf(context.globals);
    return <MicroBlockRenderer labels={microBlockStoryLabels(l)} block={clarifyBlock(l)} disabled onSelectChoice={fn()} />;
  },
  play: async ({ canvasElement }) => {
    for (const chip of within(canvasElement).getAllByRole("button")) {
      await expect(chip).toBeDisabled();
    }
  },
};
