import type { ChatStatus, UIMessage } from "ai";
import { memo } from "react";
import { HIDDEN_TOOL_STEPS } from "../i18n";
import type { ChatDict } from "../i18n";
import { formatElapsed } from "../telemetry";
import { statusedSteps } from "../tool-steps";
import { DataPartCard } from "./DataPartCard";
import { MessageText, MessageTurn } from "./MessagePresentation";
import { SettledFootprint } from "./SettledFootprint";
import { ToolStepBadge } from "./ToolStepBadge";

type Part = UIMessage["parts"][number];
type ToolPart = Extract<Part, { toolCallId: string }>;
type PartProps = Readonly<{ part: Part; dict: ChatDict; superseded: boolean; settled: boolean }>;

function isToolPart(part: Part): part is ToolPart {
  return part.type.startsWith("tool-") || part.type === "dynamic-tool";
}

function nonToolParts(message: UIMessage): readonly Part[] {
  return message.parts.filter((part) => !isToolPart(part));
}

function MessagePart({ part, dict, superseded, settled }: PartProps) {
  if (part.type === "text") return <MessageText text={part.text} />;
  if (part.type === "data-response") return <DataPartCard data={part.data} dict={dict} superseded={superseded} pending={!settled} />;
  return null;
}

function partKey(messageId: string, part: Part, index: number): string {
  return `${messageId}:${part.type}:${String(index)}`;
}

function ToolBadges({ parts, dict, settled }: Readonly<{ parts: readonly ToolPart[]; dict: ChatDict; settled: boolean }>) {
  const badges = statusedSteps(parts).map(({ step, status }) => {
    const displayStatus = settled && status === "running" ? "error" : status;
    return <ToolStepBadge key={step.toolCallId} type={step.type} status={displayStatus} dict={dict} />;
  });
  return badges;
}

type PipelineProps = Readonly<{
  parts: readonly ToolPart[];
  settled: boolean;
  elapsedLabel?: string;
  dict: ChatDict;
}>;

function Pipeline({ parts, settled, elapsedLabel, dict }: PipelineProps) {
  if (parts.length === 0) return null;
  const badges = <ToolBadges parts={parts} dict={dict} settled={settled} />;
  if (!settled) return <div className="grid min-w-0 gap-1 py-1">{badges}</div>;
  return <SettledFootprint elapsedLabel={elapsedLabel} dict={dict}>{badges}</SettledFootprint>;
}

type RailProps = Readonly<{ message: UIMessage; settled: boolean; elapsedLabel?: string; dict: ChatDict }>;

/** The turn's progress rail: tool badges for every turn — selection turns
 * stream their `plan_selected` step like any other (TURN-4 #955, bypass
 * detection deleted). Hidden steps are filtered here, the earliest point, so
 * no downstream component ever sees them. */
function MessageRail({ message, settled, elapsedLabel, dict }: RailProps) {
  const parts = message.parts.filter(isToolPart).filter((part) => !HIDDEN_TOOL_STEPS.has(part.type.replace(/^tool-/, "")));
  return <Pipeline parts={parts} settled={settled} elapsedLabel={elapsedLabel} dict={dict} />;
}

type BodyProps = Readonly<{
  parts: readonly Part[];
  messageId: string;
  dict: ChatDict;
  settled: boolean;
  supersededKeys: ReadonlySet<string>;
}>;

function MessageBody({ parts, messageId, dict, settled, supersededKeys }: BodyProps) {
  return parts.map((part, index) => {
    const key = partKey(messageId, part, index);
    return <MessagePart key={key} part={part} dict={dict} settled={settled} superseded={supersededKeys.has(key)} />;
  });
}

type ItemProps = Readonly<{
  message: UIMessage;
  dict: ChatDict;
  settled: boolean;
  elapsedLabel?: string;
  supersededKeys: ReadonlySet<string>;
}>;

/** Memoized so a streaming SSE chunk re-renders only the row whose message
 * actually changed; every prop is a primitive or a stable reference. */
const MessageItem = memo(function MessageItem({ message, dict, settled, elapsedLabel, supersededKeys }: ItemProps) {
  const rail = <MessageRail message={message} settled={settled} elapsedLabel={elapsedLabel} dict={dict} />;
  return (
    <MessageTurn role={message.role}>
      {settled ? null : rail}
      <MessageBody parts={nonToolParts(message)} messageId={message.id} dict={dict} settled={settled} supersededKeys={supersededKeys} />
      {settled ? rail : null}
    </MessageTurn>
  );
});

function isActive(status: ChatStatus): boolean {
  return status === "submitted" || status === "streaming";
}

function elapsedFor(isLast: boolean, settledDurationMs?: number): string | undefined {
  if (!isLast || settledDurationMs === undefined) return undefined;
  return formatElapsed(settledDurationMs);
}

type RowProps = Readonly<{
  message: UIMessage;
  isLast: boolean;
  dict: ChatDict;
  status: ChatStatus;
  settledDurationMs?: number;
  supersededKeys: ReadonlySet<string>;
}>;

/** One live message row: the last one of an active stream shows its working. */
export function MessageRow({ message, isLast, dict, status, settledDurationMs, supersededKeys }: RowProps) {
  const settled = !(isLast && isActive(status));
  return (
    <MessageItem message={message} dict={dict} settled={settled} elapsedLabel={elapsedFor(isLast, settledDurationMs)} supersededKeys={supersededKeys} />
  );
}
