import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { StateNotice } from "./StateNotice";
import { copy, storyLocaleOf } from "../../../.storybook/storybook-copy";

const meta = {
  title: "Washi/Primitives/StateNotice",
  component: StateNotice,
  args: { state: "empty", title: "" },
} satisfies Meta<typeof StateNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {
  render: (_args, context) => {
    const l = storyLocaleOf(context.globals);
    return <StateNotice state="empty" title={copy("noPointsYet", l)} hint={copy("addFirstPoint", l)} />;
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("status")).toBeVisible();
  },
};

export const Loading: Story = {
  render: (_args, context) => {
    const l = storyLocaleOf(context.globals);
    return <StateNotice state="loading" label={copy("loading", l)} rows={3} />;
  },
  play: async ({ canvasElement, globals }) => {
    await expect(within(canvasElement).getByRole("status", { name: copy("loading", storyLocaleOf(globals)) })).toBeVisible();
  },
};

export const ErrorWithRetry: Story = {
  render: (_args, context) => {
    const l = storyLocaleOf(context.globals);
    return <StateNotice state="error" title={copy("loadFailed", l)} hint={copy("retryHint", l)} retryLabel={copy("retryLabel", l)} onRetry={fn()} />;
  },
  play: async ({ canvasElement, globals }) => {
    await expect(within(canvasElement).getByRole("alert")).toBeVisible();
    await userEvent.click(within(canvasElement).getByRole("button", { name: copy("retryLabel", storyLocaleOf(globals)) }));
  },
};
