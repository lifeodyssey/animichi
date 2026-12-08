import type { Meta, StoryObj } from "@storybook/react-vite";
import { TermsOfService } from "./TermsOfService";

const meta = { title: "Legal/Terms of Service", component: TermsOfService, parameters: { layout: "fullscreen" } } satisfies Meta<typeof TermsOfService>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
