/**
 * `LaunchpadStage` — Act 1 of the Option 1 progressive `/chat` workbench
 * (`d-flow-1-launchpad.html` & `d-option1-progressive.html`): quiet Kyoto
 * Washi centered stage (`max-w-[648px]`) with コンちゃん greeting, concentric
 * rounded dual-state composer, and single-axis `0.5px` hairline starter rows.
 * Zero empty draft box, zero empty map slab!
 */

import { FoxGuidance } from "./FoxGuidance";
import { WorkbenchComposer } from "./WorkbenchComposer";
import type { GuidanceKey, WorkbenchCopy } from "./workbench-copy";

export type LaunchpadStageProps = Readonly<{
  copy: WorkbenchCopy;
  guidance: GuidanceKey;
  busy: boolean;
  composerDisabled: boolean;
  errorDetail?: string;
  onDismissError?: () => void;
  onSendMessage: (text: string) => void;
  onAttachScreenshots: (files: readonly File[]) => void;
}>;

interface StarterRowSpec {
  readonly id: string;
  readonly label: string;
  readonly query: string;
}

function startersOf(copy: WorkbenchCopy): readonly StarterRowSpec[] {
  return [
    { id: "eupho", label: copy.starter1Label, query: copy.starter1Query },
    { id: "kimi", label: copy.starter2Label, query: copy.starter2Query },
    { id: "yuru", label: copy.starter3Label, query: copy.starter3Query },
  ];
}

function LaunchpadHeader({ copy }: Readonly<{ copy: WorkbenchCopy }>) {
  return (
    <header className="flex items-center gap-3.5">
      <img src="/brand/fox-center-peek.webp" alt={copy.assistantTurnLabel} width={48} height={48} className="size-10 shrink-0 object-contain sm:size-12" />
      <div className="min-w-0"><h1 className="m-0 font-display text-[1.25rem] font-semibold leading-snug text-ink sm:text-[1.625rem]">{copy.emptyConversationTitle}</h1><p className="m-0 mt-1 text-caption text-ink-secondary">{copy.emptyConversationHint}</p></div>
    </header>
  );
}

function StarterRow({ starter, disabled, onSelect }: Readonly<{ starter: StarterRowSpec; disabled: boolean; onSelect: (query: string) => void }>) {
  return (
    <button type="button" disabled={disabled} onClick={() => { onSelect(starter.query); }} className="ui-tap v4-focus-ring flex min-h-[46px] w-full items-center justify-between gap-3 border-b-[length:var(--hairline)] border-separator bg-transparent px-1.5 py-2.5 text-left text-caption font-medium text-ink transition-colors hover:bg-surface-subtle/60 disabled:cursor-not-allowed disabled:opacity-50">
      <span className="min-w-0 flex-1 text-[13px] leading-snug">{starter.label}</span><span aria-hidden="true" className="shrink-0 text-ink-secondary">→</span>
    </button>
  );
}

function StarterList({ copy, disabled, onSendMessage }: Readonly<{ copy: WorkbenchCopy; disabled: boolean; onSendMessage: (text: string) => void }>) {
  return (
    <div role="group" aria-label={copy.starterListLabel} className="flex flex-col border-t-[length:var(--hairline)] border-separator">
      {startersOf(copy).map((starter) => <StarterRow key={starter.id} starter={starter} disabled={disabled} onSelect={onSendMessage} />)}
    </div>
  );
}

function LaunchpadStatus({ props }: Readonly<{ props: LaunchpadStageProps }>) {
  const quiet = props.guidance === "guidanceIdle" && props.errorDetail === undefined;
  return <FoxGuidance guidance={props.guidance} copy={props.copy} detail={props.errorDetail} onDismissError={props.onDismissError} className={quiet ? "sr-only" : "px-0 py-0"} />;
}

export function LaunchpadStage(props: LaunchpadStageProps) {
  return (
    <section id="workbench-pane-conversation" aria-label={props.copy.conversationTab} className="flex min-h-0 flex-1 flex-col items-center justify-between overflow-y-auto bg-washi px-4 py-6 md:justify-center md:px-10 md:py-12">
      <div className="flex w-full max-w-[648px] flex-col gap-5"><LaunchpadHeader copy={props.copy} /><LaunchpadStatus props={props} />
        <WorkbenchComposer copy={props.copy} variant="launchpad" busy={props.busy} disabled={props.composerDisabled} onSendMessage={props.onSendMessage} onAttachScreenshots={props.onAttachScreenshots} />
        <StarterList copy={props.copy} disabled={props.busy || props.composerDisabled} onSendMessage={props.onSendMessage} />
      </div><div role="log" aria-live="polite" aria-label={props.copy.transcriptLabel} className="sr-only" />
    </section>
  );
}
