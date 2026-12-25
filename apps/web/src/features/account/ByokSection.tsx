/**
 * `ByokSection` — the 44px zero-jump BYOK controls of the in-place Settings
 * dialog (FE-T3C). Pure props only: the host owns the form state, the probe
 * lifecycle and the credential storage; this surface renders the state and
 * reports the visitor's actions.
 *
 * The zero-jump contract, by construction:
 * - every interactive control (provider pills, the key input, the show/hide
 *   toggle, save/test and clear) carries the 44px `ui-tap` floor;
 * - the status/error slot reserves a fixed two-line height (`min-h`) whether
 *   empty, showing a validation message, the probe spinner, or the saved
 *   state — toggling any of those swaps text inside the slot and never moves
 *   a single control below it;
 * - the key visibility toggle swaps ONLY the input's `type` attribute, so
 *   the input's box is identical in both postures;
 * - the base-URL field never unmounts: it collapses in place (`invisible`,
 *   `aria-hidden`, untabbable, no border) outside the openai-compatible
 *   family, so switching provider pills shifts nothing vertically.
 *
 * The raw key is never rendered back from storage — the form state is the
 * input's only source, exactly as the legacy Task-6 settings established.
 */

import { useState } from "react";
import "../../components/ui/ui.css";
import type { ByokProvider } from "../../lib/byok/byok-storage";
import { cn } from "../../lib/utils";
import type { AccountCopyKey } from "./copy";
import type { ByokCredentialStatus } from "./lib/byok-view";
import { providerCopyKey } from "./lib/byok-view";
import { ByokStatusSlot } from "./ByokStatusSlot";

type Copy = Record<AccountCopyKey, string>;

export interface ByokFormValues {
  readonly provider: ByokProvider;
  readonly apiKey: string;
  readonly model: string;
  readonly baseUrl: string;
}

export interface ByokSectionProps {
  readonly form: ByokFormValues;
  readonly status: ByokCredentialStatus;
  /** Whether a credential is actually persisted — NOT derived from the
   * transient status, so a validation failure on an empty form never
   * reveals the Clear control for a key that does not exist. */
  readonly hasSavedKey: boolean;
  readonly testing: boolean;
  readonly showKey: boolean;
  readonly keyErrorKey: AccountCopyKey | null;
  /** The BYOK write side is signed-in-only (Devin r4 thread 1): locked
   * disables key entry and Save while leaving Clear active — revoking a
   * stored credential is always safe, and a key saved earlier must stay
   * revocable even signed out. */
  readonly keyLocked?: boolean;
  readonly onProvider: (provider: ByokProvider) => void;
  readonly onApiKey: (value: string) => void;
  readonly onModel: (value: string) => void;
  readonly onBaseUrl: (value: string) => void;
  readonly onToggleShowKey: () => void;
  readonly onSave: () => void;
  readonly onClear: () => void;
  readonly copy: Copy;
}

export const PROVIDERS: readonly ByokProvider[] = ["openai-compatible", "anthropic", "gemini"];

const PILL = "ui-tap v4-focus-ring inline-flex items-center justify-center rounded-full border px-4 text-caption font-medium transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none";
const INPUT = "ui-tap-input v4-focus-ring block w-full rounded-control border border-border bg-washi px-4 text-body text-ink placeholder:text-ink-secondary";
/* Field rows go horizontal at `md`: the label takes a fixed gutter beside
 * the control instead of its own line, the compaction that lets the whole
 * dialog rest unsliced inside `85dvh` on the desk. */
const LABEL = "mb-1 block text-caption font-medium text-ink md:mb-0 md:w-24 md:shrink-0 md:self-center";
const FIELD_ROW = "flex flex-col md:flex-row md:gap-3";

function ProviderPills({ form, testing, onProvider, copy }: Readonly<Pick<ByokSectionProps, "form" | "testing" | "onProvider" | "copy">>) {
  const pill = (provider: ByokProvider) => {
    const choose = () => { onProvider(provider); };
    const active = form.provider === provider;
    const classes = cn(PILL, active ? "border-inari bg-inari-soft text-ink" : "border-hairline bg-washi text-ink hover:bg-surface-subtle");
    return <button key={provider} type="button" aria-pressed={active} disabled={testing} onClick={choose} className={classes}>{copy[providerCopyKey(provider)]}</button>;
  };
  return <div role="group" aria-label={copy.byokProviderLabel} className="flex flex-wrap gap-2">{PROVIDERS.map(pill)}</div>;
}

function KeyInput(props: Readonly<Pick<ByokSectionProps, "form" | "testing" | "showKey" | "keyErrorKey" | "keyLocked" | "onApiKey" | "copy">>) {
  const onChange = (event: React.ChangeEvent<HTMLInputElement>) => { props.onApiKey(event.target.value); };
  const invalid = props.keyErrorKey !== null;
  return <input id="byok-key-input" type={props.showKey ? "text" : "password"} value={props.form.apiKey} autoComplete="off" placeholder={props.copy.apiKeyPlaceholder} aria-invalid={invalid} aria-describedby="byok-status-slot" disabled={props.testing || props.keyLocked === true} onChange={onChange} className={cn(INPUT, "min-w-0 flex-1", invalid ? "border-negative" : "")} />;
}

function KeyRow(props: Readonly<Pick<ByokSectionProps, "form" | "testing" | "showKey" | "keyErrorKey" | "keyLocked" | "onApiKey" | "onToggleShowKey" | "copy">>) {
  return <div className="flex items-stretch gap-2"><KeyInput {...props} /><KeyVisibilityToggle showKey={props.showKey} testing={props.testing} onToggleShowKey={props.onToggleShowKey} copy={props.copy} /></div>;
}

function KeyField(props: Readonly<Pick<ByokSectionProps, "form" | "testing" | "showKey" | "keyErrorKey" | "keyLocked" | "onApiKey" | "onToggleShowKey" | "copy">>) {
  return <div className={FIELD_ROW}><label className={LABEL} htmlFor="byok-key-input">{props.copy.apiKeyLabel}</label><KeyRow {...props} /></div>;
}

/* Both labels occupy the one grid cell — the inactive one is an invisible,
 * aria-hidden ghost — so the button's box is always the wider label's and a
 * toggle never shifts the key input or the controls below it horizontally
 * or vertically, in any locale. */
function KeyVisibilityToggle({ showKey, testing, onToggleShowKey, copy }: Readonly<Pick<ByokSectionProps, "showKey" | "testing" | "onToggleShowKey" | "copy">>) {
  const cell = "col-start-1 row-start-1";
  return (
    <button type="button" aria-pressed={showKey} disabled={testing} onClick={onToggleShowKey} className={cn(PILL, "inline-grid shrink-0 border-hairline bg-washi text-ink")}>
      <span aria-hidden={!showKey} className={cn(cell, showKey ? "" : "invisible")}>{copy.hideKeyLabel}</span>
      <span aria-hidden={showKey} className={cn(cell, showKey ? "invisible" : "")}>{copy.showKeyLabel}</span>
    </button>
  );
}

function ModelField({ form, testing, onModel, copy }: Readonly<Pick<ByokSectionProps, "form" | "testing" | "onModel" | "copy">>) {
  const onChange = (event: React.ChangeEvent<HTMLInputElement>) => { onModel(event.target.value); };
  return (
    <div className={FIELD_ROW}>
      <label className={LABEL} htmlFor="byok-model-input">{copy.modelLabel}</label>
      <input id="byok-model-input" type="text" value={form.model} autoComplete="off" disabled={testing} onChange={onChange} className={INPUT} />
    </div>
  );
}

function BaseUrlInput({ form, testing, visible, onBaseUrl }: Readonly<{ form: ByokFormValues; testing: boolean; visible: boolean; onBaseUrl: (value: string) => void }>) {
  const onChange = (event: React.ChangeEvent<HTMLInputElement>) => { onBaseUrl(event.target.value); };
  return <input id="byok-base-url-input" type="text" value={form.baseUrl} autoComplete="off" disabled={testing || !visible} tabIndex={visible ? undefined : -1} onChange={onChange} className={cn(INPUT, "tabular-nums")} />;
}

function BaseUrlField({ form, testing, onBaseUrl, copy }: Readonly<Pick<ByokSectionProps, "form" | "testing" | "onBaseUrl" | "copy">>) {
  const visible = form.provider === "openai-compatible";
  const inputColumn = <div className="min-w-0 flex-1"><BaseUrlInput form={form} testing={testing} visible={visible} onBaseUrl={onBaseUrl} /><p className="mt-1 text-caption leading-snug text-ink-secondary">{copy.baseUrlHelp}</p></div>;
  return (
    <div aria-hidden={!visible} className={cn(FIELD_ROW, visible ? "" : "invisible")}>
      <label className={LABEL} htmlFor="byok-base-url-input">{copy.baseUrlLabel}</label>
      {inputColumn}
    </div>
  );
}

function ActionRow({ testing, hasSavedKey, keyLocked, onSave, onClear, copy }: Readonly<Pick<ByokSectionProps, "testing" | "hasSavedKey" | "keyLocked" | "onSave" | "onClear" | "copy">>) {
  const hasKey = hasSavedKey;
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={testing || keyLocked === true} onClick={onSave} className={cn(PILL, "border-transparent bg-inari text-on-inari hover:bg-inari-pressed disabled:opacity-50")}>{copy.saveKeyLabel}</button>
      <ClearButton visible={hasKey} testing={testing} onClear={onClear} copy={copy} />
    </div>
  );
}

function ClearButton({ visible, testing, onClear, copy }: Readonly<{ visible: boolean; testing: boolean; onClear: () => void; copy: Copy }>) {
  const classes = cn(PILL, "border-hairline bg-washi text-negative", visible ? "" : "invisible");
  return <button type="button" disabled={testing || !visible} tabIndex={visible ? undefined : -1} onClick={onClear} className={classes}>{copy.clearKeyLabel}</button>;
}

function CredentialFields(props: ByokSectionProps) {
  return <><KeyField {...props} /><ModelField {...props} /><BaseUrlField {...props} /></>;
}

function SectionFields(props: ByokSectionProps) {
  const actions = <ActionRow testing={props.testing} hasSavedKey={props.hasSavedKey} keyLocked={props.keyLocked} onSave={props.onSave} onClear={props.onClear} copy={props.copy} />;
  const lockHint = props.keyLocked === true ? <p className="text-caption leading-snug text-ink-secondary">{props.copy.byokSignInHint}</p> : null;
  return <><ProviderPills form={props.form} testing={props.testing} onProvider={props.onProvider} copy={props.copy} /><CredentialFields {...props} /><ByokStatusSlot status={props.status} testing={props.testing} copy={props.copy} />{actions}{lockHint}</>;
}

function isByokAutoExpanded(props: ByokSectionProps): boolean {
  return props.hasSavedKey || props.testing || props.status.kind !== "none";
}

function disclosureSummaryText(props: ByokSectionProps): string {
  if (props.status.kind === "valid") return props.copy.keySavedValid;
  if (props.status.kind === "stored") return props.copy.keyStoredUntested;
  return props.copy.noKeyYet;
}

function ByokDisclosureToggle({ expanded, onToggle, props }: Readonly<{ expanded: boolean; onToggle: () => void; props: ByokSectionProps }>) {
  const action = expanded ? props.copy.byokCollapseLabel : props.copy.byokEditLabel;
  return (
    <button type="button" aria-expanded={expanded} aria-controls="byok-fields-panel" onClick={onToggle} className="ui-tap v4-focus-ring flex w-full items-center justify-between gap-2 rounded-[10px] bg-surface-subtle/70 px-3 text-left text-caption transition-colors hover:bg-surface-subtle">
      <span className="min-w-0 truncate text-ink-secondary">{disclosureSummaryText(props)}</span>
      <span className="shrink-0 font-semibold text-ink">{action} <span aria-hidden="true">{expanded ? "⌃" : "⌄"}</span></span>
    </button>
  );
}

function ExpandedPanel({ props }: Readonly<{ props: ByokSectionProps }>) {
  return (
    <div id="byok-fields-panel" className="mt-1 flex flex-col gap-1.5">
      <SectionFields {...props} />
      <p className="text-caption leading-snug text-ink-secondary">{props.copy.keySavedHint}</p>
    </div>
  );
}

export function ByokSection(props: ByokSectionProps) {
  const autoOpen = isByokAutoExpanded(props);
  const [manualOpen, setManualOpen] = useState(false);
  const expanded = autoOpen || manualOpen;
  return (
    <section id="api-key" aria-label={props.copy.byokSection} className="flex flex-col gap-1.5">
      <h3 className="text-caption font-semibold text-ink">{props.copy.byokSection}</h3>{autoOpen ? null : <ByokDisclosureToggle expanded={expanded} onToggle={() => { setManualOpen((prev) => !prev); }} props={props} />}{expanded ? <ExpandedPanel props={props} /> : null}
    </section>
  );
}
