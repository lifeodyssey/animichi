import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppHome } from "./AppHome";

const meta = {
  title: "Home/AppHome",
  component: AppHome,
  parameters: { layout: "fullscreen" },
  args: { onSearch: () => undefined },
} satisfies Meta<typeof AppHome>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
