import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Button } from "./Button";
import { copy, storyLocaleOf } from "../../../.storybook/storybook-copy";

const meta = {
  title: "Washi/Primitives/Button",
  component: Button,
  args: { children: "button", onClick: fn() },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

/* Sample copy follows the toolbar locale: actionable labels are localized
 * through `storybook-copy` so a screen reader never voices Japanese under an
 * en/zh document language. Args spread keeps the meta's `onClick` wired so
 * play assertions measure the real handler. */
function label(key: "beginPilgrimage" | "delete" | "close" | "saving", globals: unknown): string {
  return copy(key, storyLocaleOf(globals));
}

export const Primary: Story = {
  args: { variant: "primary" },
  render: (args, context) => <Button {...args}>{label("beginPilgrimage", context.globals)}</Button>,
};
export const Secondary: Story = {
  args: { variant: "secondary" },
  render: (args, context) => <Button {...args}>{label("beginPilgrimage", context.globals)}</Button>,
};
export const Ghost: Story = {
  args: { variant: "ghost" },
  render: (args, context) => <Button {...args}>{label("beginPilgrimage", context.globals)}</Button>,
};
export const Destructive: Story = {
  args: { variant: "destructive" },
  render: (args, context) => <Button {...args}>{label("delete", context.globals)}</Button>,
};
export const Icon: Story = {
  args: { variant: "icon" },
  render: (args, context) => <Button {...args} aria-label={label("close", context.globals)}>×</Button>,
};

export const Loading: Story = {
  render: (args, context) => <Button {...args} loading>{label("saving", context.globals)}</Button>,
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByRole("button");
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toBeDisabled();
  },
};

export const Disabled: Story = {
  render: (args, context) => <Button {...args} disabled>{label("beginPilgrimage", context.globals)}</Button>,
  play: async ({ canvasElement, args }) => {
    const button = within(canvasElement).getByRole("button");
    await userEvent.click(button);
    await expect(args.onClick).not.toHaveBeenCalled();
  },
};

export const Pressable: Story = {
  render: (args, context) => <Button {...args}>{label("beginPilgrimage", context.globals)}</Button>,
  play: async ({ canvasElement, args }) => {
    const button = within(canvasElement).getByRole("button");
    await userEvent.click(button);
    await expect(args.onClick).toHaveBeenCalledTimes(1);
  },
};
