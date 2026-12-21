import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BYOK_DEFAULT_MODEL,
  clearByokConfig,
  getByokConfig,
  getByokVisionSupported,
  saveByokConfig,
  setByokVisionSupported,
} from "../../lib/byok/byok-storage";
import type { ByokConfig, ByokProvider, ByokSaveError } from "../../lib/byok/byok-storage";
import { runByokProbe } from "./byok-probe";
import type { ByokProbeOutcome } from "./byok-probe";

/**
 * State for BYOK on the dedicated settings page (issue #284 Task 6). Saving is
 * deliberately fused with probing (OQ-2): one `/v1/byok/probe` request
 * validates the credential AND detects vision support, so configuring a key
 * costs the user exactly one probe. The raw key lives in the form state only
 * until save; after save the field is cleared and never re-filled from
 * storage, so the credential is never rendered back into the DOM.
 */

export type ByokInlineError =
  | ByokSaveError
  | "credential_rejected"
  | "unreachable"
  | "egress_blocked"
  | "invalid_request"
  | "requires_login"
  | "probe_failed";

export type ByokPhase = "idle" | "checking";

export interface ByokFormState {
  readonly provider: ByokProvider;
  readonly apiKey: string;
  readonly model: string;
  readonly baseUrl: string;
}

export interface ByokSettingsView {
  readonly form: ByokFormState;
  readonly saved: boolean;
  readonly vision: boolean | null;
  readonly phase: ByokPhase;
  readonly error: ByokInlineError | null;
  readonly setProvider: (provider: ByokProvider) => void;
  readonly setApiKey: (value: string) => void;
  readonly setModel: (value: string) => void;
  readonly setBaseUrl: (value: string) => void;
  readonly save: () => void;
  readonly clear: () => void;
}

const KNOWN_DEFAULTS = new Set<string>(Object.values(BYOK_DEFAULT_MODEL));

export function defaultModelFor(provider: ByokProvider): string {
  if (provider === "openai-compatible") return "";
  return BYOK_DEFAULT_MODEL[provider];
}

/** OQ-1: switching family pre-fills the named default unless the user typed
 * their own model name — a hand-entered value always survives the switch.
 * Exported as the single source of truth: the settings-dialog stories reuse
 * it for their harness, and the retired account-side copy is gone. */
export function modelAfterSwitch(provider: ByokProvider, current: string): string {
  const untouched = current.trim() === "" || KNOWN_DEFAULTS.has(current);
  return untouched ? defaultModelFor(provider) : current;
}

function initialForm(): ByokFormState {
  const saved = getByokConfig();
  if (saved === null) return { provider: "openai-compatible", apiKey: "", model: "", baseUrl: "" };
  return { provider: saved.provider, apiKey: "", model: saved.model, baseUrl: saved.baseUrl ?? "" };
}

function baseUrlEntry(form: ByokFormState, baseUrl: string): Readonly<{ baseUrl?: string }> {
  if (form.provider !== "openai-compatible") return {};
  if (baseUrl === "") return {};
  return { baseUrl };
}

function toConfig(form: ByokFormState): ByokConfig {
  return {
    provider: form.provider,
    apiKey: form.apiKey,
    model: form.model.trim(),
    ...baseUrlEntry(form, form.baseUrl.trim()),
  };
}

const PROBE_ERRORS: Readonly<Record<Exclude<ByokProbeOutcome["kind"], "ok" | "invalid">, ByokInlineError>> = {
  rejected: "credential_rejected",
  unreachable: "unreachable",
  requires_login: "requires_login",
  error: "probe_failed",
};

interface ProbeSink {
  readonly setVision: (vision: boolean | null) => void;
  readonly setError: (error: ByokInlineError | null) => void;
  readonly setPhase: (phase: ByokPhase) => void;
}

/** #479 P2-1: a non-definitive probe (any `error_code` on a 200) leaves the
 * stored vision flag in its unprobed `null` state — `vision: false` is only
 * persisted when the provider itself cleanly refused the image part. */
function applyOk(outcome: Extract<ByokProbeOutcome, { kind: "ok" }>, sink: ProbeSink): void {
  if (!outcome.definitive) {
    sink.setVision(null);
    return;
  }
  setByokVisionSupported(outcome.vision);
  sink.setVision(outcome.vision);
}

function applyOutcome(outcome: ByokProbeOutcome, sink: ProbeSink): void {
  sink.setPhase("idle");
  if (outcome.kind === "ok") {
    applyOk(outcome, sink);
    return;
  }
  sink.setError(outcome.kind === "invalid" ? outcome.code : PROBE_ERRORS[outcome.kind]);
}

type Probe = typeof runByokProbe;
interface Generation { current: number }

/** #480 P2-2: each run claims a generation AND owns an `AbortController`;
 * the next run (a re-save), a clear, or the hook's unmount aborts the
 * superseded fetch in flight, so a stale probe can neither paint its outcome
 * over the panel nor keep a dead request burning. */
interface ProbeControl {
  readonly generation: Generation;
  readonly controller: { current: AbortController | null };
  readonly abortInFlight: () => void;
}

function useProbeControl(generation: Generation): ProbeControl {
  const controller = useRef<AbortController | null>(null);
  const abortInFlight = useCallback(() => { controller.current?.abort(); }, []);
  useEffect(() => () => { controller.current?.abort(); }, []);
  return useMemo(() => ({ generation, controller, abortInFlight }), [generation, abortInFlight]);
}

/** Claims the next generation, aborts the probe it supersedes, and starts a
 * fresh abort controller for its own fetch. */
function claimProbeRun(control: ProbeControl): { claimed: number; signal: AbortSignal } {
  const claimed = ++control.generation.current;
  control.abortInFlight();
  const next = new AbortController();
  control.controller.current = next;
  return { claimed, signal: next.signal };
}

function useProbeRun(baseUrl: string, probe: Probe, sink: ProbeSink, control: ProbeControl): () => void {
  return useCallback(() => {
    const { claimed, signal } = claimProbeRun(control);
    const settle = (outcome: ByokProbeOutcome) => {
      if (control.generation.current === claimed) applyOutcome(outcome, sink);
    };
    sink.setPhase("checking");
    void probe(baseUrl, signal).then(settle).catch(() => { settle({ kind: "error" }); });
  }, [baseUrl, probe, sink, control]);
}

interface PanelState {
  readonly form: ByokFormState;
  readonly saved: boolean;
  readonly vision: boolean | null;
  readonly phase: ByokPhase;
  readonly error: ByokInlineError | null;
}

function initialState(): PanelState {
  const form = initialForm();
  const saved = getByokConfig() !== null;
  const vision = getByokVisionSupported();
  return { form, saved, vision, phase: "idle", error: null };
}

type Patch = Partial<PanelState>;
type Apply = (patch: Patch) => void;

function useSink(apply: Apply): ProbeSink {
  return useMemo(() => ({
    setVision: (vision: boolean | null) => { apply({ vision }); },
    setError: (error: ByokInlineError | null) => { apply({ error }); },
    setPhase: (phase: ByokPhase) => { apply({ phase }); },
  }), [apply]);
}

type PatchForm = (patch: Partial<ByokFormState>, form: ByokFormState) => void;

function fieldSetters(form: ByokFormState, patchForm: PatchForm) {
  return {
    setProvider: (provider: ByokProvider) => { patchForm({ provider, model: modelAfterSwitch(provider, form.model) }, form); },
    setApiKey: (apiKey: string) => { patchForm({ apiKey }, form); },
    setModel: (model: string) => { patchForm({ model }, form); },
    setBaseUrl: (baseUrl: string) => { patchForm({ baseUrl }, form); },
  };
}

function useFieldSetters(state: PanelState, apply: Apply) {
  const patchForm = useCallback<PatchForm>((patch, form) => {
    apply({ form: { ...form, ...patch }, error: null });
  }, [apply]);
  return fieldSetters(state.form, patchForm);
}

/** Persists the form, reporting validation failure inline; returns whether
 * the credential landed. */
function persistForm(form: ByokFormState, apply: Apply): boolean {
  const result = saveByokConfig(toConfig(form));
  if (!result.ok) {
    apply({ error: result.error });
    return false;
  }
  return true;
}

function commitSave(form: ByokFormState, apply: Apply, runProbe: () => void, allowWrites: boolean): void {
  /* The write-side gate: refusing without feedback would look broken, so the
   * visitor sees the same inline error the edge's `byok_requires_login`
   * produces — the message already exists for exactly this meaning. */
  if (!allowWrites) {
    apply({ error: "requires_login" });
    return;
  }
  if (!persistForm(form, apply)) return;
  apply({ form: { ...form, apiKey: "" }, saved: true, vision: null, error: null });
  runProbe();
}

function useSaveAction(state: PanelState, apply: Apply, runProbe: () => void, allowWrites: boolean): () => void {
  const { form } = state;
  return useCallback(() => { commitSave(form, apply, runProbe, allowWrites); }, [form, apply, runProbe, allowWrites]);
}

function useClearAction(apply: Apply, control: ProbeControl): () => void {
  return useCallback(() => {
    control.generation.current += 1;
    control.abortInFlight();
    clearByokConfig();
    apply({ ...initialState() });
  }, [apply, control]);
}

/** `allowWrites` (Devin r4 thread 1): whether a new credential may be
 * written at all. The server rejects BYOK saves from visitors without a
 * session, so the write side refuses them at the hook too — a re-rendered
 * Save click after sign-out can never persist a key for someone who isn't
 * signed in. `clear` is deliberately unaffected: revoking a stored key is
 * always safe. */
export function useByokSettings(baseUrl: string, probe: Probe = runByokProbe, allowWrites = true): ByokSettingsView {
  const [state, setState] = useState<PanelState>(initialState);
  const generation = useRef(0);
  const apply = useCallback<Apply>((patch) => { setState((prev) => ({ ...prev, ...patch })); }, []);
  const control = useProbeControl(generation);
  const runProbe = useProbeRun(baseUrl, probe, useSink(apply), control);
  const save = useSaveAction(state, apply, runProbe, allowWrites);
  return { ...state, ...useFieldSetters(state, apply), save, clear: useClearAction(apply, control) };
}
