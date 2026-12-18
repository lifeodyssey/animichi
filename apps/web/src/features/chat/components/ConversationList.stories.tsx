import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { chatDictFor } from "../i18n";
import { HistoryReplayPreview } from "../../../../.storybook/chat-chrome/HistoryReplayPreview";
import { historyReplayFixtures, supersededHistoryFixtures } from "../../../../.storybook/chat-chrome/history-replay-fixtures";

const entries = [
  { role: "user", content: "宇治を一日で歩きたい" },
  { role: "assistant", content: "朝から回れる順番を考えるね。" },
] as const;
const meta = {
  title: "Chat/History/ConversationList", component: HistoryReplayPreview,
  parameters: { chatViewport: "component", layout: "centered", docs: { description: { component: "Static history replay. Every assistant entry carries the scrubbed structured answer the turn recorded, so the replay is the same card the stream showed — never reconstructed from text or intent — and older versions of the route document wear the previous-version badge. Plain legacy rows without a structured record stay bubbles. The owner supplies loading/error outcomes and the session id. Retry enters waiting only. No real session restoration, Chat layout or backend changes are included." } } },
  globals: { locale: "zh" }, args: { entries: historyReplayFixtures("zh"), dict: chatDictFor("zh"), status: "ready", historyStatus: "success", sessionId: "history-preview", onRetry: fn() },
  argTypes: { dict: { control: false }, historyStatus: { control: "select", options: ["idle", "loading", "error", "success"] } },
  render: (args) => <HistoryReplayPreview key={`${args.dict.locale}:${args.historyStatus ?? "legacy"}:${args.sessionId ?? "none"}`} {...args} />,
} satisfies Meta<typeof HistoryReplayPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Ready: Story = {};
export const Loading: Story = { args: { entries: [], historyStatus: "loading" } };
export const Failed: Story = { args: { entries: [], historyStatus: "error" } };
export const SupersededRoute: Story = { args: { entries: supersededHistoryFixtures("zh") } };
export const Refreshing: Story = { args: { historyStatus: "loading" } };
export const RefreshFailed: Story = { args: { historyStatus: "error" } };
export const TextOnlyReplay: Story = { globals: { locale: "ja" }, args: { entries } };
export const Empty: Story = { args: { entries: [] } };
export const Inactive: Story = { args: { historyStatus: "idle" } };
export const Narrow: Story = { parameters: { chatViewport: "component-narrow" } };
export const English: Story = { ...Narrow, globals: { locale: "en" }, args: { entries: historyReplayFixtures("en") } };
export const Japanese: Story = { ...Narrow, globals: { locale: "ja" }, args: { entries: historyReplayFixtures("ja") } };
