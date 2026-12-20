import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { useState } from "react";
import { Badge, Chip } from "./Badge";
import { Ja, copy, storyLocaleOf } from "../../../.storybook/storybook-copy";

const meta = {
  title: "Washi/Primitives/Badge",
  component: Badge,
  args: { children: "badge" },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

/* Japanese proper nouns and fixed sample strings (place names, the anime
 * title, the hanko stamp) are wrapped `lang="ja"` through <Ja> so a screen
 * reader never voices them under an en/zh document language. */
export const Neutral: Story = { render: () => <Badge><Ja>聖地</Ja></Badge> };
export const Inari: Story = { render: () => <Badge tone="inari"><Ja>聖地</Ja></Badge> };
export const Fox: Story = { render: () => <Badge tone="fox"><Ja>聖地</Ja></Badge> };
export const HankoCheckedIn: Story = { render: () => <Badge tone="hanko"><Ja>巡礼済</Ja></Badge> };
export const Positive: Story = { render: () => <Badge tone="positive"><Ja>営業中</Ja></Badge> };
export const Warning: Story = { render: () => <Badge tone="warning"><Ja>閉店間際</Ja></Badge> };
export const Negative: Story = { render: () => <Badge tone="negative"><Ja>休業日</Ja></Badge> };
export const Info: Story = { render: () => <Badge tone="info"><Ja>季節限定</Ja></Badge> };
export const BangumiHue: Story = { render: () => <Badge bangumiHue={250}><Ja>響け！ユーフォニアム</Ja></Badge> };

function SelectableDemo() {
  const [selected, setSelected] = useState(false);
  return <Chip selected={selected} onSelect={() => { setSelected(!selected); }}><Ja>宇治橋</Ja></Chip>;
}

export const ChipSelectable: StoryObj<Meta> = {
  render: () => <SelectableDemo />,
  play: async ({ canvasElement }) => {
    const chip = within(canvasElement).getByRole("button", { name: "宇治橋" });
    await expect(chip).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(chip);
    await expect(chip).toHaveAttribute("aria-pressed", "true");
  },
};

export const ChipDismissible: StoryObj<Meta> = {
  render: (_args, context) => <Chip onSelect={fn()} onDismiss={fn()} dismissLabel={copy("dismissLabel", storyLocaleOf(context.globals))}><Ja>三室戸寺</Ja></Chip>,
  play: async ({ canvasElement, globals }) => {
    const dismiss = within(canvasElement).getByRole("button", { name: copy("dismissLabel", storyLocaleOf(globals)) });
    await expect(dismiss).toBeVisible();
    await userEvent.click(dismiss);
  },
};

export const ChipDisabled: StoryObj<Meta> = {
  render: () => <Chip disabled onSelect={fn()}><Ja>平等院</Ja></Chip>,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("button")).toBeDisabled();
  },
};
