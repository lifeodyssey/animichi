/**
 * `ChatTranscript` — the borderless Kyoto Washi conversation stream of the
 * Option 1 workbench: user turns sit in right-aligned soft pills, AI turns
 * render with ZERO boxed bubbles (24px コンちゃん fox head + direct 16px
 * prose), and recognition candidates / Tier-2 micro-blocks flow inline as
 * hairline editorial rows.
 */

import { Suspense, lazy } from "react";
import type { MicroBlock, RecognizedPoint } from "@animichi/contract";
import { cn } from "../../lib/utils";
import type { WorkbenchCopy } from "./workbench-copy";

const LazyMicroBlockRenderer = lazy(async () => {
  const module = await import("../../features/micro-blocks/MicroBlockRenderer");
  return { default: module.MicroBlockRenderer };
});

export interface WorkbenchMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

export type ChatTranscriptProps = Readonly<{
  copy: WorkbenchCopy;
  messages: readonly WorkbenchMessage[];
  microBlocks: readonly MicroBlock[];
  recognizedCandidates?: readonly RecognizedPoint[];
  recognitionClarification?: string;
  disabled?: boolean;
  onSelectChoice?: (choiceId: string) => void;
  onPlanCandidate?: (pointId: string) => void;
  className?: string;
}>;

function EmptyConversation({ copy }: Readonly<{ copy: WorkbenchCopy }>) {
  return (
    <div className="px-4 py-8">
      <p className="font-display text-lg font-semibold text-ink">{copy.emptyConversationTitle}</p>
      <p className="mt-2 text-caption text-ink-secondary">{copy.emptyConversationHint}</p>
    </div>
  );
}

function UserTurn({ copy, message }: Readonly<{ copy: WorkbenchCopy; message: WorkbenchMessage }>) {
  return (
    <div className="flex flex-col items-end py-1.5">
      <span className="sr-only">{copy.userTurnLabel}</span>
      <p className="m-0 max-w-[85%] whitespace-pre-wrap rounded-[14px] bg-surface-subtle px-3.5 py-2 text-caption leading-relaxed text-ink">{message.text}</p>
    </div>
  );
}

function AssistantTurn({ copy, message }: Readonly<{ copy: WorkbenchCopy; message: WorkbenchMessage }>) {
  return (
    <div className="flex flex-col gap-1.5 py-1.5">
      <div className="flex items-center gap-2"><img src="/brand/fox-center-peek.webp" alt="" width={24} height={24} className="size-6 shrink-0 object-contain" /><strong className="text-caption font-semibold text-ink">{copy.assistantTurnLabel}</strong></div>
      <p className="m-0 max-w-prose whitespace-pre-wrap text-body leading-[1.6] text-ink">{message.text}</p>
    </div>
  );
}

function TranscriptTurn({ copy, message }: Readonly<{ copy: WorkbenchCopy; message: WorkbenchMessage }>) {
  if (message.role === "user") return <UserTurn copy={copy} message={message} />;
  return <AssistantTurn copy={copy} message={message} />;
}

function confidenceText(copy: WorkbenchCopy, confidence: number): string {
  return `${copy.confidenceLabel} ${String(Math.round(confidence * 100))}%`;
}

function chipPropsOf(copy: WorkbenchCopy, candidate: RecognizedPoint, disabled: boolean, onPlanCandidate?: (pointId: string) => void) {
  return {
    type: "button" as const,
    disabled: disabled || onPlanCandidate === undefined,
    "aria-label": `${copy.candidatePlanLabel}: ${candidate.point.name}`,
    onClick: () => { onPlanCandidate?.(candidate.point.id); },
    className: "ui-tap v4-focus-ring flex min-h-11 flex-col items-start rounded-[10px] border border-hairline bg-surface-subtle/60 px-3 py-1.5 text-left hover:bg-surface-subtle",
  };
}

function CandidateChip({ copy, candidate, disabled, onPlanCandidate }: Readonly<{ copy: WorkbenchCopy; candidate: RecognizedPoint; disabled: boolean; onPlanCandidate?: (pointId: string) => void }>) {
  return (
    <button {...chipPropsOf(copy, candidate, disabled, onPlanCandidate)}>
      <span lang="ja" className="text-caption font-medium text-ink">{candidate.point.name}</span>
      <span className="text-caption text-ink-secondary">{confidenceText(copy, candidate.confidence)}</span>
    </button>
  );
}

function CandidateList({ copy, candidates, disabled, onPlanCandidate }: Readonly<{ copy: WorkbenchCopy; candidates: readonly RecognizedPoint[]; disabled: boolean; onPlanCandidate?: (pointId: string) => void }>) {
  if (candidates.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {candidates.map((candidate) => <li key={candidate.point.id}><CandidateChip copy={copy} candidate={candidate} disabled={disabled} onPlanCandidate={onPlanCandidate} /></li>)}
    </ul>
  );
}

function RecognitionStrip({ copy, candidates, clarification, disabled, onPlanCandidate }: Readonly<{ copy: WorkbenchCopy; candidates: readonly RecognizedPoint[]; clarification: string | undefined; disabled: boolean; onPlanCandidate?: (pointId: string) => void }>) {
  return (
    <section aria-label={copy.recognitionStripLabel} className="border-t-[length:var(--hairline)] border-separator py-2.5">
      {clarification === undefined ? null : <p className="mb-2 text-caption text-ink-secondary">{clarification}</p>}
      <CandidateList copy={copy} candidates={candidates} disabled={disabled} onPlanCandidate={onPlanCandidate} />
    </section>
  );
}

function recognitionOf(props: ChatTranscriptProps) {
  const candidates = props.recognizedCandidates ?? [];
  if (candidates.length === 0 && props.recognitionClarification === undefined) return null;
  return <RecognitionStrip copy={props.copy} candidates={candidates} clarification={props.recognitionClarification} disabled={props.disabled === true} onPlanCandidate={props.onPlanCandidate} />;
}

function MicroBlockRow({ copy, block, disabled, onSelectChoice, onSelectPoint }: Readonly<{ copy: WorkbenchCopy; block: MicroBlock; disabled: boolean; onSelectChoice?: (choiceId: string) => void; onSelectPoint?: (pointId: string) => void }>) {
  return (
    <div className="py-2">
      <Suspense fallback={null}>
        <LazyMicroBlockRenderer block={block} disabled={disabled} onSelectChoice={onSelectChoice} onSelectPoint={onSelectPoint} fallbackText={copy.emptyConversationHint} />
      </Suspense>
    </div>
  );
}

function MicroBlockRail({ copy, microBlocks, disabled, onSelectChoice, onSelectPoint }: Readonly<{ copy: WorkbenchCopy; microBlocks: readonly MicroBlock[]; disabled: boolean; onSelectChoice?: (choiceId: string) => void; onSelectPoint?: (pointId: string) => void }>) {
  if (microBlocks.length === 0) return null;
  return (
    <section aria-label={copy.microBlocksLabel} className="border-t-[length:var(--hairline)] border-separator">
      {microBlocks.map((block, index) => <MicroBlockRow key={`${String(index)}-${block.kind}`} copy={copy} block={block} disabled={disabled} onSelectChoice={onSelectChoice} onSelectPoint={onSelectPoint} />)}
    </section>
  );
}

function transcriptIsEmpty(props: ChatTranscriptProps): boolean {
  return props.messages.length === 0 && props.microBlocks.length === 0 && (props.recognizedCandidates ?? []).length === 0 && props.recognitionClarification === undefined;
}

function transcriptContent(props: ChatTranscriptProps) {
  if (transcriptIsEmpty(props)) return <EmptyConversation copy={props.copy} />;
  return (
    <div className="flex flex-col gap-2">
      {props.messages.map((message) => <TranscriptTurn key={message.id} copy={props.copy} message={message} />)}
      {recognitionOf(props)}
      <MicroBlockRail copy={props.copy} microBlocks={props.microBlocks} disabled={props.disabled === true} onSelectChoice={props.onSelectChoice} onSelectPoint={props.onPlanCandidate} />
    </div>
  );
}

export function ChatTranscript(props: ChatTranscriptProps) {
  return (
    <div role="log" aria-live="polite" aria-label={props.copy.transcriptLabel} className={cn("shrink-0", props.className)}>
      {transcriptContent(props)}
    </div>
  );
}
