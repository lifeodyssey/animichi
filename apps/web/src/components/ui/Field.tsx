/**
 * Washi `TextInput` / `TextArea` — labelled form controls built on the
 * `@base-ui/react` Field family (ADR-0012 §2), which owns the label-control
 * association and the described-by wiring. Error display is controlled: the
 * caller passes `error` when validation has an answer, the field reports
 * `aria-invalid` through `Field.Root`'s `invalid` state and pins the message
 * with `match`. Tap targets never drop below 44px; numbers can opt into
 * tabular figures per the two-typeface token law.
 */

import { Field } from "@base-ui/react/field";
import "./ui.css";
import type { HTMLProps } from "@base-ui/react/use-render";
import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

type ControlProps = Readonly<{
  label: string;
  /** Caller-controlled validation answer; presence shows the error message. */
  error?: string;
  /** Explanatory hint rendered under the control, always visible. */
  helper?: string;
  /** Loading posture: the control reports busy and refuses edits. */
  loading?: boolean;
  /** Numeric readouts opt into tabular figures (the two-typeface token law). */
  tabularNums?: boolean;
}>;

export type TextInputProps = ControlProps & Omit<InputHTMLAttributes<HTMLInputElement>, "className"> & { className?: string };
export type TextAreaProps = ControlProps & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className"> & { className?: string };

const CONTROL_BASE =
  "v4-focus-ring block w-full border border-hairline bg-surface px-4 text-body text-ink placeholder:text-ink-secondary transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50 read-only:bg-surface-subtle";

function controlClasses(shape: "input" | "area", invalid: boolean, tabular: boolean, className?: string): string {
  const sizing = shape === "input" ? "ui-tap-input rounded-xl" : "ui-tap-area rounded-xl py-3";
  const ring = invalid ? "border-negative" : "";
  const nums = tabular ? "tabular-nums" : "";
  return cn(CONTROL_BASE, sizing, ring, nums, className);
}

function Label({ children }: Readonly<{ children: ReactNode }>) {
  return <Field.Label className="mb-1.5 block text-caption font-medium text-ink">{children}</Field.Label>;
}

function HelperText({ children }: Readonly<{ children: ReactNode }>) {
  return <Field.Description className="mt-1.5 text-caption text-ink-secondary">{children}</Field.Description>;
}

function ErrorText({ message }: Readonly<{ message: string | undefined }>) {
  if (message === undefined) return null;
  return (
    <Field.Error match className="mt-1.5 text-caption text-negative">
      {message}
    </Field.Error>
  );
}

function sharedFieldProps(input: ControlProps & { disabled?: boolean }): Readonly<{ disabled: boolean; invalid: boolean; className: string }> {
  return { disabled: input.disabled === true, invalid: input.error !== undefined, className: "w-full" };
}

/** Identity wiring keys must reach `Field.Control` as its own component
 * props, not as render-element props: Base UI registers a caller-provided
 * `id` against `Field.Label`'s `htmlFor` and merges a caller-provided
 * `aria-describedby` with the generated helper/error ids (space-separated,
 * deduplicated). Spreading the raw caller values over `controlProps`
 * inside the render element would clobber that merged wiring instead. */
type WiringKeys = "id" | "aria-describedby" | "aria-labelledby" | "aria-invalid";

/** Enforced on `Field.Control` itself (`readOnly`/`aria-busy` carry the
 * loading state; `disabled` travels through `Field.Root`): if these keys
 * survived in `rest`, a caller `readOnly={false}` spread after
 * `controlProps` would silently re-enable editing of a loading control. */
type EnforcedKeys = "readOnly" | "aria-busy" | "disabled";

type AriaInvalid = boolean | "true" | "false" | "grammar" | "spelling";

function wiringOf(props: Readonly<Partial<Record<WiringKeys, unknown>>>) {
  return {
    id: props.id as string | undefined,
    "aria-describedby": props["aria-describedby"] as string | undefined,
    "aria-labelledby": props["aria-labelledby"] as string | undefined,
    "aria-invalid": props["aria-invalid"] as AriaInvalid | undefined,
  };
}

function passThrough<T extends ControlProps & { className?: string }>(props: T): Omit<T, keyof ControlProps | "className" | WiringKeys | EnforcedKeys> {
  const full = props as T & Partial<Record<WiringKeys | EnforcedKeys, unknown>>;
  const { label: _l, error: _e, helper: _h, loading: _ld, tabularNums: _t, className: _c, id: _i, "aria-describedby": _d, "aria-labelledby": _lby, "aria-invalid": _inv, readOnly: _ro, "aria-busy": _ab, disabled: _dis, ...rest } = full;
  return rest;
}

/* Base UI's control registration (label click-to-focus, validation) travels
 * through the render callback: the consumer's element-typed props live on
 * the element itself, so a textarea never masquerades as input-typed props
 * on `Field.Control`. Consumer props land AFTER the wiring spread because
 * the wiring carries undefined defaults for `defaultValue`/`value` that
 * would otherwise erase the consumer's own values. */
function renderInput(rest: Omit<TextInputProps, keyof ControlProps | "className" | WiringKeys | EnforcedKeys>) {
  return (controlProps: HTMLProps) => <input {...controlProps} {...rest} />;
}

function renderArea(rest: Omit<TextAreaProps, keyof ControlProps | "className" | WiringKeys | EnforcedKeys>, rows: number) {
  return (controlProps: HTMLProps) => <textarea rows={rows} {...controlProps} {...rest} />;
}

export function TextInput(props: TextInputProps) {
  const invalid = props.error !== undefined;
  const busy = props.loading === true ? true : undefined;
  const readOnly = (props.readOnly ?? false) || props.loading === true;
  const control = <Field.Control {...wiringOf(props)} render={renderInput(passThrough(props))} readOnly={readOnly} aria-busy={busy} className={controlClasses("input", invalid, props.tabularNums === true, props.className)} />;
  return <Field.Root {...sharedFieldProps(props)}><Label>{props.label}</Label>{control}<Helper>{props.helper}</Helper><ErrorText message={props.error} /></Field.Root>;
}

export function TextArea(props: TextAreaProps) {
  const invalid = props.error !== undefined;
  const busy = props.loading === true ? true : undefined;
  const readOnly = (props.readOnly ?? false) || props.loading === true;
  const control = <Field.Control {...wiringOf(props)} render={renderArea(passThrough(props), props.rows ?? 3)} readOnly={readOnly} aria-busy={busy} className={controlClasses("area", invalid, props.tabularNums === true, props.className)} />;
  return <Field.Root {...sharedFieldProps(props)}><Label>{props.label}</Label>{control}<Helper>{props.helper}</Helper><ErrorText message={props.error} /></Field.Root>;
}

function Helper({ children }: Readonly<{ children: ReactNode }>) {
  if (children === undefined) return null;
  return <HelperText>{children}</HelperText>;
}
