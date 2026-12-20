import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { StateNotice } from "./StateNotice";

const meta = {
  title: "Washi/Primitives/StateNotice",
  component: StateNotice,
} satisfies Meta<typeof StateNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {
  args: { state: "empty", title: "まだ聖地がありません", hint: "地図から最初の一箇所を加えましょう" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("status")).toBeVisible();
  },
};

export const Loading: Story = {
  args: { state: "loading", label: "聖地を読み込み中", rows: 3 },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("status", { name: "聖地を読み込み中" })).toBeVisible();
  },
};

export const ErrorWithRetry: Story = {
  args: { state: "error", title: "読み込めませんでした", hint: "電波の届く場所でもう一度", onRetry: fn() },
  play: async ({ canvasElement, args }) => {
    await expect(within(canvasElement).getByRole("alert")).toBeVisible();
    await userEvent.click(within(canvasElement).getByRole("button", { name: "もう一度試す" }));
    await expect(args.state === "error" ? args.onRetry : undefined).toHaveBeenCalledTimes(1);
  },
};
