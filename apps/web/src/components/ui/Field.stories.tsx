import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { TextArea, TextInput } from "./Field";
import { copy, storyLocaleOf } from "../../../.storybook/storybook-copy";

const meta = {
  title: "Washi/Primitives/Field",
  component: TextInput,
  args: { label: "出発地", placeholder: "例: 宇治駅" },
} satisfies Meta<typeof TextInput>;

export default meta;
type Story = StoryObj<typeof meta>;

type Globals = Readonly<{ globals: unknown }>;

function l(context: Globals, key: Parameters<typeof copy>[0]): string {
  return copy(key, storyLocaleOf(context.globals));
}

/* Sample copy follows the toolbar locale; the play functions query by the
 * same localized label the canvas renders. */
function fieldArgs(args: Record<string, unknown>, context: Globals, extra: Record<string, unknown>) {
  return { ...args, label: l(context, "departure"), placeholder: l(context, "departurePlaceholder"), ...extra };
}

export const Rest: Story = {
  render: (args, context) => <TextInput {...fieldArgs(args, context, {})} />,
};

export const WithHelper: Story = {
  render: (args, context) => <TextInput {...fieldArgs(args, context, { helper: l(context, "addFirstPoint") })} />,
  play: async ({ canvasElement, globals }) => {
    const input = within(canvasElement).getByLabelText(copy("departure", storyLocaleOf(globals)));
    await expect(input).toHaveAccessibleDescription(new RegExp(copy("addFirstPoint", storyLocaleOf(globals)).slice(0, 6)));
  },
};

export const Invalid: Story = {
  render: (args, context) => <TextInput {...fieldArgs(args, context, { error: l(context, "departureRequired"), defaultValue: "" })} />,
  play: async ({ canvasElement, globals }) => {
    const input = within(canvasElement).getByLabelText(copy("departure", storyLocaleOf(globals)));
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(within(canvasElement).getByText(copy("departureRequired", storyLocaleOf(globals)))).toBeVisible();
  },
};

export const Disabled: Story = {
  render: (args, context) => <TextInput {...fieldArgs(args, context, { disabled: true, defaultValue: l(context, "ujiStation") })} />,
  play: async ({ canvasElement, globals }) => {
    await expect(within(canvasElement).getByLabelText(copy("departure", storyLocaleOf(globals)))).toBeDisabled();
  },
};

export const ReadOnly: Story = {
  render: (args, context) => <TextInput {...fieldArgs(args, context, { readOnly: true, defaultValue: l(context, "ujiStation") })} />,
  play: async ({ canvasElement, globals }) => {
    await expect(within(canvasElement).getByLabelText(copy("departure", storyLocaleOf(globals)))).toHaveAttribute("readonly");
  },
};

export const Loading: Story = {
  render: (args, context) => <TextInput {...fieldArgs(args, context, { loading: true, defaultValue: l(context, "searching") })} />,
  play: async ({ canvasElement, globals }) => {
    const input = within(canvasElement).getByLabelText(copy("departure", storyLocaleOf(globals)));
    await expect(input).toHaveAttribute("aria-busy", "true");
    await expect(input).toHaveAttribute("readonly");
  },
};

export const TabularNumbers: Story = {
  render: (args, context) => <TextInput {...fieldArgs(args, context, { tabularNums: true, defaultValue: "12", inputMode: "numeric" })} />,
};

export const Typing: Story = {
  render: (args, context) => <TextInput {...fieldArgs(args, context, {})} />,
  play: async ({ canvasElement, globals }) => {
    const input = within(canvasElement).getByLabelText(copy("departure", storyLocaleOf(globals)));
    await userEvent.type(input, "ab");
    await expect(input).toHaveValue("ab");
  },
};

/* TextArea stories inherit the meta's component/args shape but carry their
 * own localized label — the play functions query by the visible label, so
 * the label must live in the rendered args, never implied by a dead meta. */
function MemoLabel(context: Globals): string {
  return copy("memoLabel", storyLocaleOf(context.globals));
}

export const MultiLine: Story = {
  render: (_args, context) => <TextArea label={MemoLabel(context)} placeholder={copy("memoPlaceholder", storyLocaleOf(context.globals))} />,
};

export const MultiLineInvalid: Story = {
  render: (_args, context) => <TextArea label={MemoLabel(context)} error={copy("memoTooLong", storyLocaleOf(context.globals))} defaultValue="x" />,
  play: async ({ canvasElement, globals }) => {
    const area = within(canvasElement).getByLabelText(copy("memoLabel", storyLocaleOf(globals)));
    await expect(area).toHaveAttribute("aria-invalid", "true");
    await expect(area.tagName).toBe("TEXTAREA");
  },
};
