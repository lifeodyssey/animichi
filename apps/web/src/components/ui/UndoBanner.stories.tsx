import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { UndoBanner } from "./UndoBanner";

const meta = {
  title: "Washi/Primitives/UndoBanner",
  component: UndoBanner,
  args: {
    message: "「宇治橋」を旅程から外しました",
    onUndo: fn(),
    onExpire: fn(),
  },
} satisfies Meta<typeof UndoBanner>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Rest: Story = {
  play: async ({ canvasElement }) => {
    const status = within(canvasElement).getByRole("status");
    await expect(status).toBeVisible();
    await expect(within(canvasElement).getByRole("button", { name: "元に戻す" })).toBeEnabled();
  },
};

export const UndoPress: Story = {
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "元に戻す" }));
    await expect(args.onUndo).toHaveBeenCalledTimes(1);
  },
};

export const LongMessageTruncates: Story = {
  args: { message: "「黄檗山萬福寺と宇治川沿いの散策路」を旅程の二番目から外しました" },
};
