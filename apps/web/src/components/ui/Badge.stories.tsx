import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { useState } from "react";
import { Badge, Chip } from "./Badge";

const meta = {
  title: "Washi/Primitives/Badge",
  component: Badge,
  args: { children: "聖地" },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Neutral: Story = {};
export const Inari: Story = { args: { tone: "inari" } };
export const Fox: Story = { args: { tone: "fox" } };
export const HankoCheckedIn: Story = { args: { tone: "hanko", children: "巡礼済" } };
export const Positive: Story = { args: { tone: "positive", children: "営業中" } };
export const Warning: Story = { args: { tone: "warning", children: "閉店間際" } };
export const Negative: Story = { args: { tone: "negative", children: "休業日" } };
export const Info: Story = { args: { tone: "info", children: "季節限定" } };
export const BangumiHue: Story = { args: { bangumiHue: 250, children: "響け！ユーフォニアム" } };

function SelectableDemo() {
  const [selected, setSelected] = useState(false);
  return <Chip selected={selected} onSelect={() => { setSelected(!selected); }}>宇治橋</Chip>;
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
  render: () => <Chip onSelect={fn()} onDismiss={fn()} dismissLabel="取り除く">三室戸寺</Chip>,
  play: async ({ canvasElement }) => {
    const dismiss = within(canvasElement).getByRole("button", { name: "取り除く" });
    await expect(dismiss).toBeVisible();
    await userEvent.click(dismiss);
  },
};

export const ChipDisabled: StoryObj<Meta> = {
  render: () => <Chip disabled onSelect={fn()}>平等院</Chip>,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("button")).toBeDisabled();
  },
};
