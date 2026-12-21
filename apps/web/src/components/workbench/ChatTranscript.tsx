/**
 * `ChatTranscript` — the scrollable conversation history of the workbench.
 * Pure props: visitor turns render as quiet right-aligned lines, the fox's
 * structured answers (Tier-2 micro-blocks) render inline through the closed
 * catalog `MicroBlockRenderer`, and the empty state invites the first
 * question. Flat Kyoto-washi: hairline separators and breathing space, no
 * nested card boxes.
 */

import type { MicroBlock } from "@animichi/contract";
import { MicroBlockRenderer } from "../../features/micro-blocks/MicroBlockRenderer";
import { cn } from "../../lib/utils";
import type { WorkbenchCopy } from "./workbench-copy";

export interface WorkbenchMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

export type ChatTranscriptProps = Readonly<{
  copy: WorkbenchCopy;
  messages: readonly WorkbenchMessage[];
  microBlocks: readonly MicroBlock[];
  disabled?: boolean;
  onSelectChoice?: (choiceId: string) => void;
  className?: string;
}>;

function EmptyConversation({ copy }: Readonly<{ copy: WorkbenchCopy }>) {
  return (
    <div className="px-4 py-8">
      <p className="text-body font-medium text-ink">{copy.emptyConversationTitle}</p>
      <p className="mt-2 text-caption text-ink-secondary">{copy.emptyConversationHint}</p>
    </div>
  );
}

function UserTurn({ copy, message }: Readonly<{ copy: WorkbenchCopy; message: WorkbenchMessage }>) {
  return (
    <div className="flex flex-col items-end px-4 py-3">
      <span className="text-caption text-ink-secondary">{copy.userTurnLabel}</span>
      <p className="mt-1 max-w-prose whitespace-pre-wrap text-body text-ink">{message.text}</p>
    </div>
  );
}

function AssistantTurn({ copy, message }: Readonly<{ copy: WorkbenchCopy; message: WorkbenchMessage }>) {
  return (
    <div className="px-4 py-3">
      <span className="text-caption text-ink-secondary">{copy.assistantTurnLabel}</span>
      <p className="mt-1 max-w-prose whitespace-pre-wrap text-body text-ink">{message.text}</p>
    </div>
  );
}

function TranscriptTurn({ copy, message }: Readonly<{ copy: WorkbenchCopy; message: WorkbenchMessage }>) {
  if (message.role === "user") return <UserTurn copy={copy} message={message} />;
  return <AssistantTurn copy={copy} message={message} />;
}

function MicroBlockRow({ copy, block, disabled, onSelectChoice }: Readonly<{ copy: WorkbenchCopy; block: MicroBlock; disabled: boolean; onSelectChoice?: (choiceId: string) => void }>) {
  return (
    <div className="px-4 py-3">
      <MicroBlockRenderer block={block} disabled={disabled} onSelectChoice={onSelectChoice} fallbackText={copy.emptyConversationHint} />
    </div>
  );
}

function MicroBlockRail({ copy, microBlocks, disabled, onSelectChoice }: Readonly<{ copy: WorkbenchCopy; microBlocks: readonly MicroBlock[]; disabled: boolean; onSelectChoice?: (choiceId: string) => void }>) {
  if (microBlocks.length === 0) return null;
  return (
    <section aria-label={copy.microBlocksLabel} className="border-t border-separator">
      {microBlocks.map((block, index) => <MicroBlockRow key={`${String(index)}-${block.kind}`} copy={copy} block={block} disabled={disabled} onSelectChoice={onSelectChoice} />)}
    </section>
  );
}

function transcriptContent(props: ChatTranscriptProps) {
  if (props.messages.length === 0 && props.microBlocks.length === 0) return <EmptyConversation copy={props.copy} />;
  return (
    <>
      {props.messages.map((message) => <TranscriptTurn key={message.id} copy={props.copy} message={message} />)}
      <MicroBlockRail copy={props.copy} microBlocks={props.microBlocks} disabled={props.disabled === true} onSelectChoice={props.onSelectChoice} />
    </>
  );
}

export function ChatTranscript(props: ChatTranscriptProps) {
  return (
    <div role="log" aria-live="polite" aria-label={props.copy.transcriptLabel} className={cn("min-h-0 divide-y divide-separator overflow-y-auto", props.className)}>
      {transcriptContent(props)}
    </div>
  );
}
