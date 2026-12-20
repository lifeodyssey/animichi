import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { TextArea, TextInput } from "./Field";

const areaMeta = {
  title: "Washi/Primitives/TextArea",
  component: TextArea,
  args: { label: "旅のメモ", placeholder: "寄り道したい場所は？" },
} satisfies Meta<typeof TextArea>;

const meta = {
  title: "Washi/Primitives/Field",
  component: TextInput,
  args: { label: "出発地", placeholder: "例: 宇治駅" },
} satisfies Meta<typeof TextInput>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Rest: Story = {};

export const WithHelper: Story = {
  args: { helper: "駅名でも施設名でも探せます" },
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByLabelText("出発地");
    await expect(input).toHaveAccessibleDescription(/駅名でも施設名でも探せます/);
  },
};

export const Invalid: Story = {
  args: { error: "出発地を入力してください", defaultValue: "" },
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByLabelText("出発地");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(within(canvasElement).getByText("出発地を入力してください")).toBeVisible();
  },
};

export const Disabled: Story = {
  args: { disabled: true, defaultValue: "宇治駅" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByLabelText("出発地")).toBeDisabled();
  },
};

export const ReadOnly: Story = {
  args: { readOnly: true, defaultValue: "京阪宇治駅" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByLabelText("出発地")).toHaveAttribute("readonly");
  },
};

export const Loading: Story = {
  args: { loading: true, defaultValue: "検索中…" },
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByLabelText("出発地");
    await expect(input).toHaveAttribute("aria-busy", "true");
    await expect(input).toHaveAttribute("readonly");
  },
};

export const TabularNumbers: Story = {
  args: { label: "歩行分数", tabularNums: true, defaultValue: "12", inputMode: "numeric" },
};

export const Typing: Story = {
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByLabelText("出発地");
    await userEvent.type(input, "宇治");
    await expect(input).toHaveValue("宇治");
  },
};

export const MultiLine: StoryObj<typeof areaMeta> = {
  render: (args) => <TextArea {...args} />,
};

export const MultiLineInvalid: StoryObj<typeof areaMeta> = {
  render: (args) => <TextArea {...args} />,
  args: { error: "200文字以内で書いてください", defaultValue: "x" },
  play: async ({ canvasElement }) => {
    const area = within(canvasElement).getByLabelText("旅のメモ");
    await expect(area).toHaveAttribute("aria-invalid", "true");
    await expect(area.tagName).toBe("TEXTAREA");
  },
};
