import type { Meta, StoryObj } from "@storybook/react-vite";
import { DoorwaySummary } from "./DoorwaySummary";

const meta = {
  title: "Home/DoorwaySummary",
  component: DoorwaySummary,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof DoorwaySummary>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
