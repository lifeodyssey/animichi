/**
 * `ChatTranscript` — the scrollable conversation history of the workbench.
 * Pure props: visitor turns render as quiet right-aligned lines, the fox's
 * structured answers (Tier-2 micro-blocks) render inline through the closed
 * catalog `MicroBlockRenderer`, and the empty state invites the first
 * question. Flat Kyoto-washi: hairline separators and breathing space, no
 * nested card boxes.
 */

import { Suspense, lazy } from "react";
import type { MicroBlock, RecognizedPoint } from "@animichi/contract";
import { cn } from "../../lib/utils";
import type { WorkbenchCopy } from "./workbench-copy";

/* `@json-render` and the catalog schemas are a reply-time subsystem: they
 * load with the FIRST micro-block the fox actually sends, never with the
 * workbench entry — an empty conversation pays nothing for the renderer. */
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

function confidenceText(copy: WorkbenchCopy, confidence: number): string {
  return `${copy.confidenceLabel} ${String(Math.round(confidence * 100))}%`;
}

function chipPropsOf(copy: WorkbenchCopy, candidate: RecognizedPoint, disabled: boolean, onPlanCandidate?: (pointId: string) => void) {
  return {
    type: "button" as const,
    disabled: disabled || onPlanCandidate === undefined,
    "aria-label": `${copy.candidatePlanLabel}: ${candidate.point.name}`,
    onClick: () => { onPlanCandidate?.(candidate.point.id); },
    className: "ui-tap v4-focus-ring flex min-h-11 flex-col items-start rounded-xl border border-hairline bg-surface px-3 py-1.5 text-left",
  };
}

/* One recognized candidate: a quiet Washi chip the visitor taps to plan
 * around that Point — name, confidence, nothing else. */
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
    <section aria-label={copy.recognitionStripLabel} className="px-4 py-3">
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
    <div className="px-4 py-3">
      <Suspense fallback={null}>
        <LazyMicroBlockRenderer block={block} disabled={disabled} onSelectChoice={onSelectChoice} onSelectPoint={onSelectPoint} fallbackText={copy.emptyConversationHint} />
      </Suspense>
    </div>
  );
}

function MicroBlockRail({ copy, microBlocks, disabled, onSelectChoice, onSelectPoint }: Readonly<{ copy: WorkbenchCopy; microBlocks: readonly MicroBlock[]; disabled: boolean; onSelectChoice?: (choiceId: string) => void; onSelectPoint?: (pointId: string) => void }>) {
  if (microBlocks.length === 0) return null;
  return (
    <section aria-label={copy.microBlocksLabel} className="border-t border-separator">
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
    <>
      {props.messages.map((message) => <TranscriptTurn key={message.id} copy={props.copy} message={message} />)}
      {recognitionOf(props)}
      <MicroBlockRail copy={props.copy} microBlocks={props.microBlocks} disabled={props.disabled === true} onSelectChoice={props.onSelectChoice} onSelectPoint={props.onPlanCandidate} />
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
