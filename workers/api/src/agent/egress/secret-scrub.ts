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

export function escapeForRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const KEY_SHAPES: readonly RegExp[] = [
  /\bsk-[a-zA-Z0-9_-]{8,}/g, // OpenAI, and Anthropic's sk-ant-… prefix
  /\bAIza[a-zA-Z0-9_-]{10,}/g, // Google API keys
  /\bBearer\s+[a-zA-Z0-9._~+/=-]{8,}/gi, // any Authorization value that got copied
];

const AUTH_SCHEME = "(?:basic|bearer|digest|negotiate|token)";
const AUTHORIZATION_VALUE = new RegExp(
  `(\\bauthorization\\s*["']?\\s*[:=]\\s*["']?)(?!(?:${AUTH_SCHEME}\\s+)?\\[redacted\\])(?:${AUTH_SCHEME}\\s+)?(?:\\[redacted\\]|[^\\s,;&"'}\\]]+)`,
  "gi",
);
const ASSIGNMENT_HEAD_SOURCE = `(^|[^a-zA-Z0-9_.-])([a-zA-Z0-9_.-]+)(\\s*["']?\\s*[:=]\\s*["']?)`;
const ASSIGNMENT_VALUE = new RegExp(
  `^(?!(?:${AUTH_SCHEME}\\s+)?\\[redacted\\])(?:bearer\\s+)?(?:\\[redacted\\]|[^\\s,;&"'}\\]]+)`,
  "i",
);
const URL_ASSIGNMENT_VALUE = new RegExp(
  `^(?!(?:${AUTH_SCHEME}\\s+)?\\[redacted\\])(?:bearer\\s+)?(?:\\[redacted\\]|[^\\s,;&"'}\\]#]+)`,
  "i",
);

const URL_USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s?#@]+@/gi;
const COOKIE_HEADER = /(\b(?:set-)?cookie[ \t]*:[ \t]*)[^\s=;,"\r\n']+=[^\r\n"']+/gi;
const JSON_COOKIE_FIELD = /("(?:set-)?cookie"[ \t]*:[ \t]*")(?:\\.|[^"\\\r\n])+(")/gi;
const COOKIE_HEADER_NAMES: ReadonlySet<string> = new Set(["cookie", "set-cookie"]);

interface AssignmentSpan { readonly matchStart: number; readonly valueEnd: number; readonly prefix: string }
interface AssignmentOutput { readonly text: string; readonly emitted: number }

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

function quotedValueEnd(value: string, start: number, quote: string): number | null {
  const pattern = quote === '"' ? /^(?:\\.|[^"\\\r\n])+"/ : /^(?:\\.|[^'\\\r\n])+'/;
  const matched = pattern.exec(value.slice(start));
  return matched ? start + matched[0].length - 1 : null;
}

function secretValueEnd(value: string, start: number, query: boolean, delimiter: string): number | null {
  const quote = /["']$/.test(delimiter) ? delimiter.slice(-1) : "";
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

function spanOfMatch(value: string, head: RegExp, match: RegExpExecArray): AssignmentSpan | null {
  const { boundary, name, delimiter, valueStart } = assignmentParts(match);
  const skip = match.index + boundary.length + name.length;
  if (!isSecretName(name) || isCookieHeaderColon(value, match)) return skipAssignment(head, skip);
  if (isJsonNonStringValue(boundary, delimiter)) return skipAssignment(head, skip);
  const end = secretValueEnd(value, valueStart, isQueryAssignment(value, boundary, match.index), delimiter);
  if (end === null) return skipAssignment(head, skip);
  head.lastIndex = end;
  return { matchStart: match.index, valueEnd: end, prefix: `${boundary}${name}${delimiter}` };
}

function nextAssignmentSpan(value: string, head: RegExp): AssignmentSpan | null {
  for (let match = head.exec(value); match !== null; match = head.exec(value)) {
    const span = spanOfMatch(value, head, match);
    if (span !== null) return span;
  }
  return null;
}

function appendAssignment(output: AssignmentOutput, value: string, span: AssignmentSpan): AssignmentOutput {
  return { text: `${output.text}${value.slice(output.emitted, span.matchStart)}${span.prefix}${REDACTED}`, emitted: span.valueEnd };
}

/** Scans assignments left to right, consuming a value only for secret names. */
function redactAssignments(value: string): string {
  const head = new RegExp(ASSIGNMENT_HEAD_SOURCE, "gi");
  let output: AssignmentOutput = { text: "", emitted: 0 };
  for (let span = nextAssignmentSpan(value, head); span !== null; span = nextAssignmentSpan(value, head)) {
    output = appendAssignment(output, value, span);
  }
  return output.text + value.slice(output.emitted);
}

/** Redacts provider-shaped credentials and URL userinfo without interpreting ordinary assignments. */
export function redactCredentialValues(value: string): string {
  const authorized = value.replace(AUTHORIZATION_VALUE, `$1${REDACTED}`);
  const userinfo = authorized.replace(URL_USERINFO, `$1${REDACTED}@`);
  return KEY_SHAPES.reduce((carried, pattern) => carried.replace(pattern, REDACTED), userinfo);
}

/** Redacts provider-shaped credentials, `name=value` assignments (headers and URL queries) and URL userinfo. */
export function redactCredentialShapes(value: string): string {
  const cookies = value
    .replace(COOKIE_HEADER, `$1${REDACTED}`)
    .replace(JSON_COOKIE_FIELD, `$1${REDACTED}$2`);
  return redactAssignments(redactCredentialValues(cookies));
}

/**
 * Every non-blank literal is redacted, however short. A length floor here
 * would be an exception to "redact the raw key value" that nothing authorises:
 * a short key is a bad key, not a key that may leak. Blank is the one
 * exclusion, because an empty pattern matches between every character — and
 * `EgressPolicy` already refuses a blank key before a scrub is ever needed.
 * Longer literals go first so one key never matches a prefix of another.
 */
export function literalPatternOf(literals: readonly string[]): RegExp | null {
  const forms = [...new Set(literals.filter((literal) => literal.length > 0))]
    .sort((left, right) => right.length - left.length)
    .map(escapeForRegex);
  return forms.length === 0 ? null : new RegExp(forms.join("|"), "g");
}

/** Replaces literals once per non-marker segment so output markers are never rescanned. */
export function redactLiteralForms(value: string, pattern: RegExp | null): string {
  if (pattern === null) return value;
  return value.split(REDACTED).map((part) => part.replace(pattern, REDACTED)).join(REDACTED);
}

export class SecretScrub {
  private readonly pattern: RegExp | null;
  readonly redactionTailLength: number;

  constructor(secrets: readonly string[] = []) {
    this.pattern = literalPatternOf(secrets.map((secret) => secret.trim()));
    this.redactionTailLength = Math.max(256, ...secrets.map((secret) => secret.length));
  }

  text(value: string): string {
    return redactLiteralForms(redactCredentialShapes(value), this.pattern);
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
