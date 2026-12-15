// BYOK egress red lines (#1248, W0-S5): keys must not survive into a log line,
// a span attribute or an error body.
//
// The Workers side has no equivalent of the Python request layer's header
// redaction (`SENSITIVE_HEADERS` in
// `animichi/interfaces/routes/_middleware.py`), because there is
// no middleware between an SDK error and `console.error`. So the scrub is an
// explicit object a caller runs its text and payloads through *before* they
// reach `console.*` or Logfire.
//
// Two layers, and both are needed. The literal secret catches the exact value
// this request carried — the case that actually matters. The shape patterns
// catch a key this request never saw: a provider echoing a *different*
// credential back in an error body, an `Authorization` header captured into a
// diagnostic, a key pasted into a prompt. Neither layer subsumes the other.

/**
 * An interface rather than `Readonly<Record<…>>`: a mapped type cannot appear
 * inside its own definition (TS2456), and this structure is recursive.
 */
export interface ScrubbableRecord {
  readonly [key: string]: ScrubbableValue;
}

export type ScrubbableValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | Error
  | readonly ScrubbableValue[]
  | ScrubbableRecord;

import { isSecretName, mapCredentialTree, REDACTED, type TreeRules } from "./credential-tree.ts";
import { cookieSpans, multiParamAuthorizationSpans } from "./cookie-spans.ts";
import { isEscapedQuoteAt, literalSpans, matchSpan, redactSpans, regexSpans, type ScrubSpan } from "./scrub-spans.ts";

export { isSecretName, isSensitiveAttribute, mapCredentialTree, propertyEntries, REDACTED, type TreeRules } from "./credential-tree.ts";

/**
 * The text of an arbitrary thrown value. One home for it, because three
 * callers want the same sentence and only differ on whether they scrub it:
 * `SecretScrub.errorText` does, the spike's two probes report the runtime's
 * own words verbatim so a platform refusal is recognisable.
 */
export function thrownMessageOf(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return typeof error === "string" ? error : "unknown error";
}

const KEY_SHAPES: readonly RegExp[] = [
  /\bsk-[a-zA-Z0-9_-]{8,}/g, // OpenAI, and Anthropic's sk-ant-… prefix
  /\bAIza[a-zA-Z0-9_-]{10,}/g, // Google API keys
  /\bBearer\s+[a-zA-Z0-9._~+/=-]{8,}/gi, // any Authorization value that got copied
];

const AUTH_SCHEME = "(?:basic|bearer|digest|negotiate|token)";
const AUTHORIZATION_VALUE = new RegExp(
  `(\\bauthorization[ \\t]*["']?[ \\t]*[:=][ \\t]*["']?)(?!(?:${AUTH_SCHEME}[ \\t]+)?\\[redacted\\])(?:${AUTH_SCHEME}[ \\t]+)?(?:\\[redacted\\]|[^\\s,;&"'}\\]]+)`,
  "gi",
);
const ASSIGNMENT_HEAD_SOURCE = `(^|[^a-zA-Z0-9_.-])([a-zA-Z0-9_.-]+)([ \\t]*["']?[ \\t]*[:=][ \\t]*["']?)`;
const ASSIGNMENT_VALUE = new RegExp(
  `^(?!(?:${AUTH_SCHEME}[ \\t]+)?\\[redacted\\])(?:bearer[ \\t]+)?(?:\\[redacted\\]|[^\\s,;&"'}\\]]+)`,
  "i",
);
const URL_ASSIGNMENT_VALUE = new RegExp(
  `^(?!(?:${AUTH_SCHEME}[ \\t]+)?\\[redacted\\])(?:bearer[ \\t]+)?(?:\\[redacted\\]|[^\\s,;&"'}\\]#]+)`,
  "i",
);
const URL_USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s?#@]+@/gi;
const COOKIE_HEADER_NAMES: ReadonlySet<string> = new Set(["cookie", "set-cookie"]);

function queryPrefixAt(value: string, matchStart: number): string {
  const before = value.slice(0, matchStart);
  const start = Math.max(before.lastIndexOf(" "), before.lastIndexOf("\n"), before.lastIndexOf("\t"), before.lastIndexOf('"'), before.lastIndexOf("'"));
  return before.slice(start + 1);
}

function isQueryAssignment(value: string, boundary: string, matchStart: number): boolean {
  if (boundary === "?") return true;
  if (boundary !== "&") return false;
  return queryPrefixAt(value, matchStart).includes("?");
}

function isApostrophe(value: string, index: number): boolean {
  const word = /[A-Za-z0-9_]/;
  return word.test(value[index - 1] ?? "") && word.test(value[index + 1] ?? "");
}

function isStringQuote(value: string, index: number, quote: string): boolean {
  if (value[index] !== quote || isEscapedQuoteAt(value, index)) return false;
  return quote !== "'" || !isApostrophe(value, index);
}

function isClosingQuoteAt(value: string, index: number, quote: string): boolean {
  const lineStart = Math.max(value.lastIndexOf("\n", index - 1), value.lastIndexOf("\r", index - 1)) + 1;
  let count = 0;
  for (let cursor = lineStart; cursor < index; cursor += 1) {
    if (isStringQuote(value, cursor, quote)) count += 1;
  }
  return count % 2 === 1;
}

function quotedValueEnd(value: string, start: number, quote: string): number | null {
  const pattern = quote === '"' ? /^(?:\\.|[^"\\\r\n])+"/ : /^(?:\\.|[^'\\\r\n])+'/;
  const matched = pattern.exec(value.slice(start));
  return matched ? start + matched[0].length - 1 : null;
}

function sameLevelEscapedQuote(value: string, index: number): boolean {
  let slashes = 0;
  for (let cursor = index; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) slashes += 1;
  return slashes % 4 === 1;
}

function firstClosingEscapedQuote(value: string, start: number, limit: number): number {
  for (let cursor = start; cursor + 1 < limit; cursor += 1) {
    if (value[cursor] === "\\" && value[cursor + 1] === '"' && sameLevelEscapedQuote(value, cursor)) return cursor;
  }
  return -1;
}

function escapedQuotedSpan(value: string, start: number): ScrubSpan | null {
  if (!value.startsWith('\\"', start)) return null;
  const close = firstClosingEscapedQuote(value, start + 2, nextUnescapedDoubleQuote(value, start));
  return close === -1 || close === start + 2 ? null : { start: start + 2, end: close };
}

function nextUnescapedDoubleQuote(value: string, start: number): number {
  for (let cursor = start; cursor < value.length; cursor += 1) {
    if (value[cursor] === '"' && !isEscapedQuoteAt(value, cursor)) return cursor;
  }
  return value.length;
}

function secretValueRange(value: string, start: number, query: boolean, delimiter: string): ScrubSpan | null {
  if (value.startsWith('\\"', start)) return escapedQuotedSpan(value, start);
  const end = secretValueEnd(value, start, query, delimiter);
  return end === null ? null : { start, end };
}

function secretValueEnd(value: string, start: number, query: boolean, delimiter: string): number | null {
  const quote = /["']$/.test(delimiter) ? delimiter.slice(-1) : "";
  if (quote !== "" && isClosingQuoteAt(value, start - 1, quote)) return null;
  if (quote !== "") return quotedValueEnd(value, start, quote);
  const pattern = query ? URL_ASSIGNMENT_VALUE : ASSIGNMENT_VALUE;
  const matched = pattern.exec(value.slice(start));
  return matched ? start + matched[0].length : null;
}

function isJsonNonStringValue(boundary: string, delimiter: string): boolean {
  const quotedKey = boundary === '"' || boundary === "'";
  const jsonKey = quotedKey && delimiter.startsWith(boundary) && delimiter.includes(":");
  return jsonKey && !/["']$/.test(delimiter);
}

function assignmentParts(match: RegExpExecArray) {
  const boundary = match[1] ?? "", name = match[2] ?? "", delimiter = match[3] ?? "";
  return { boundary, name, delimiter, valueStart: match.index + match[0].length };
}

function skipAssignment(head: RegExp, index: number): null {
  head.lastIndex = index;
  return null;
}

function linePrefixAt(value: string, index: number): string {
  const lineStart = Math.max(value.lastIndexOf("\n", index - 1), value.lastIndexOf("\r", index - 1)) + 1;
  return value.slice(lineStart, index);
}

function isSingleLineToken(value: string, start: number): boolean {
  const line = value.slice(start).split(/[\r\n]/, 1)[0] ?? "";
  return /^\S+(?:[ \t]*)$/.test(line);
}

function isCookieHeaderColon(value: string, match: RegExpExecArray): boolean {
  const { boundary, name, delimiter, valueStart } = assignmentParts(match);
  if (!delimiter.includes(":") || !COOKIE_HEADER_NAMES.has(name.toLowerCase())) return false;
  if (delimiter.includes("\n") || delimiter.includes("\r")) return true;
  const lineStart = /^[ \t]*$/.test(linePrefixAt(value, match.index + boundary.length));
  return !lineStart || !isSingleLineToken(value, valueStart);
}

function spanOfMatch(value: string, head: RegExp, match: RegExpExecArray): ScrubSpan | null {
  const { boundary, name, delimiter, valueStart } = assignmentParts(match);
  const skip = match.index + boundary.length + name.length;
  if (!isSecretName(name) || isCookieHeaderColon(value, match)) return skipAssignment(head, skip);
  if (isJsonNonStringValue(boundary, delimiter)) return skipAssignment(head, skip);
  const range = secretValueRange(value, valueStart, isQueryAssignment(value, boundary, match.index), delimiter);
  if (range === null) return skipAssignment(head, skip);
  head.lastIndex = range.end;
  return range;
}

function nextAssignmentSpan(value: string, head: RegExp): ScrubSpan | null {
  for (let match = head.exec(value); match !== null; match = head.exec(value)) {
    const span = spanOfMatch(value, head, match);
    if (span !== null) return span;
  }
  return null;
}

function assignmentSpans(value: string): ScrubSpan[] {
  const head = new RegExp(ASSIGNMENT_HEAD_SOURCE, "gi");
  const spans: ScrubSpan[] = [];
  for (let span = nextAssignmentSpan(value, head); span !== null; span = nextAssignmentSpan(value, head)) {
    spans.push(span);
  }
  return spans;
}

function authorizationSpans(value: string): ScrubSpan[] {
  return [...regexSpans(value, AUTHORIZATION_VALUE, (match) => matchSpan(match, (match[1] ?? "").length)), ...multiParamAuthorizationSpans(value)];
}

function userinfoSpans(value: string): ScrubSpan[] {
  return regexSpans(value, URL_USERINFO, (match) => matchSpan(match, (match[1] ?? "").length, 1));
}

function keyShapeSpans(value: string): ScrubSpan[] {
  return KEY_SHAPES.flatMap((pattern) => regexSpans(value, pattern, (match) => matchSpan(match)));
}

function credentialValueSpans(value: string): ScrubSpan[] {
  return [...authorizationSpans(value), ...userinfoSpans(value), ...keyShapeSpans(value)];
}

function shapeSpans(value: string): ScrubSpan[] {
  return [...cookieSpans(value), ...credentialValueSpans(value), ...assignmentSpans(value)];
}

function storedShapeSpans(value: string): ScrubSpan[] {
  return [...cookieSpans(value), ...credentialValueSpans(value)];
}

/** Redacts provider-shaped credentials and URL userinfo without interpreting ordinary assignments. */
export function redactCredentialValues(value: string): string {
  return redactSpans(value, credentialValueSpans(value));
}

/** Redacts stored free text: bound literals plus high-confidence credentials, never ordinary assignments. */
export function redactStoredText(value: string, literals: readonly string[]): string {
  return redactSpans(value, [...storedShapeSpans(value), ...literalSpans(value, literals)]);
}

/** Redacts provider-shaped credentials, `name=value` assignments (headers and URL queries) and URL userinfo. */
export function redactCredentialShapes(value: string): string {
  return redactSpans(value, shapeSpans(value));
}

/** Redacts shape spans and bound literals together on the original text, replacing merged intervals once. */
export function redactCredentialText(value: string, literals: readonly string[]): string {
  return redactSpans(value, [...shapeSpans(value), ...literalSpans(value, literals)]);
}

/** Replaces literals on the original text without rescanning generated or existing markers. */
export function redactLiteralForms(value: string, literals: readonly string[]): string {
  return redactSpans(value, literalSpans(value, literals));
}

export class SecretScrub {
  private readonly literals: readonly string[];
  readonly redactionTailLength: number;

  constructor(secrets: readonly string[] = []) {
    const trimmed = secrets.map((secret) => secret.trim()).filter((secret) => secret.length > 0);
    this.literals = [...new Set(trimmed)];
    this.redactionTailLength = Math.max(256, ...secrets.map((secret) => secret.length));
  }

  text(value: string): string {
    return redactCredentialText(value, this.literals);
  }

  /** Deep-scrubs every string in a structure bound for a log or a span. */
  payload(value: ScrubbableValue): ScrubbableValue {
    return mapCredentialTree(value, this.#rules()) as ScrubbableValue;
  }

  /** The message of an arbitrary thrown value, scrubbed. */
  errorText(error: unknown): string {
    return this.text(thrownMessageOf(error));
  }

  #rules(): TreeRules {
    const text = (value: string) => this.text(value);
    return {
      text, key: text, field: (key, _value, recurse) => isSecretName(key) ? REDACTED : recurse(),
      tuple: (name) => [text(name), REDACTED], attributes: true,
    };
  }
}
