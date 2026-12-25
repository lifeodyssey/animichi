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
import { KeepTogetherTitle } from "./keep-together";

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
  /** Small committed scene still, desktop only (`sm:` and up) — a thumb of
   * the route's own scenery, never a decorative stock photo. */
  readonly thumb: string;
}

function startersOf(copy: WorkbenchCopy): readonly StarterRowSpec[] {
  return [
    { id: "eupho", label: copy.starter1Label, query: copy.starter1Query, thumb: "/images/landing/route-uji.webp" },
    { id: "kimi", label: copy.starter2Label, query: copy.starter2Query, thumb: "/images/landing/suga-shrine-anime-source.webp" },
    { id: "yuru", label: copy.starter3Label, query: copy.starter3Query, thumb: "/images/landing/route-sangubashi.webp" },
  ];
}

function LaunchpadHeader({ copy }: Readonly<{ copy: WorkbenchCopy }>) {
  return (
    <header className="flex items-center gap-3.5">
      <img src="/brand/fox-center-peek.webp" alt={copy.assistantTurnLabel} width={48} height={48} className="size-10 shrink-0 object-contain sm:size-12" />
      <h1 className="m-0 min-w-0 font-display text-[1.25rem] font-semibold leading-snug text-ink sm:text-[1.625rem]"><KeepTogetherTitle text={copy.emptyConversationTitle} /></h1>
    </header>
  );
}

function StarterCard({ starter, disabled, onSelect }: Readonly<{ starter: StarterRowSpec; disabled: boolean; onSelect: (query: string) => void }>) {
  return (
    <button type="button" disabled={disabled} onClick={() => { onSelect(starter.query); }} className="ui-tap v4-focus-ring overflow-hidden rounded-[14px] border-0 bg-surface-subtle/75 p-3.5 pb-3.5 text-left text-[13px] leading-snug text-ink transition-colors hover:bg-surface-subtle disabled:cursor-not-allowed disabled:opacity-50 sm:p-0">
      <img src={starter.thumb} alt="" loading="lazy" className="hidden aspect-[16/10] w-full object-cover sm:block" />
      <span className="block sm:px-3.5 sm:py-3">{starter.label}</span>
    </button>
  );
}

function StarterList({ copy, disabled, onSendMessage }: Readonly<{ copy: WorkbenchCopy; disabled: boolean; onSendMessage: (text: string) => void }>) {
  return (
    <div role="group" aria-label={copy.starterListLabel} className="mt-2 grid gap-2.5 sm:grid-cols-3">
      {startersOf(copy).map((starter) => <StarterCard key={starter.id} starter={starter} disabled={disabled} onSelect={onSendMessage} />)}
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
