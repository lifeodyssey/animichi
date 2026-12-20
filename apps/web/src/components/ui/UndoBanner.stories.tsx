import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { UndoBanner, type UndoBannerProps } from "./UndoBanner";
import { Ja, copy, storyLocaleOf } from "../../../.storybook/storybook-copy";

const meta = {
  title: "Washi/Primitives/UndoBanner",
  component: UndoBanner,
  args: {
    message: "「宇治橋」を旅程から外しました",
    undoLabel: "元に戻す",
    onUndo: fn(),
    onExpire: fn(),
  },
} satisfies Meta<typeof UndoBanner>;

export default meta;
type Story = StoryObj<typeof meta>;

function localizedUndoArgs(args: UndoBannerProps, globals: unknown): UndoBannerProps {
  return { ...args, message: copy("undoMessage", storyLocaleOf(globals)), undoLabel: copy("undoLabel", storyLocaleOf(globals)) };
}

export const Rest: Story = {
  render: (args, context) => <UndoBanner {...localizedUndoArgs(args, context.globals)} />,
  play: async ({ canvasElement, globals }) => {
    const status = within(canvasElement).getByRole("status");
    await expect(status).toBeVisible();
    await expect(within(canvasElement).getByRole("button", { name: copy("undoLabel", storyLocaleOf(globals)) })).toBeEnabled();
  },
};

export const UndoPress: Story = {
  render: (args, context) => <UndoBanner {...localizedUndoArgs(args, context.globals)} />,
  play: async ({ canvasElement, args, globals }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: copy("undoLabel", storyLocaleOf(globals)) }));
    await expect(args.onUndo).toHaveBeenCalledTimes(1);
  },
};

/* The long-message story keeps its fixed Japanese content as a proper-noun
 * sample marked lang="ja" — it demonstrates wrapping, not localized copy. */
export const LongMessageWraps: Story = {
  args: { message: "「黄檗山萬福寺と宇治川沿いの散策路」を旅程の二番目から外しました" },
  render: (args) => (
    <Ja>
      <UndoBanner {...args} undoLabel={copy("undoLabel", "ja")} />
    </Ja>
  ),
};
