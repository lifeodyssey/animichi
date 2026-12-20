import type { Meta, StoryObj } from "@storybook/react-vite";
import { Surface } from "./Surface";

const meta = {
  title: "Washi/Primitives/Surface",
  component: Surface,
  args: { children: "Surface — flat Kyoto washi paper, one hairline border, no shadow." },
} satisfies Meta<typeof Surface>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Washi: Story = { args: { variant: "washi" } };
export const Paper: Story = { args: { variant: "paper" } };
export const Subtle: Story = { args: { variant: "subtle" } };
