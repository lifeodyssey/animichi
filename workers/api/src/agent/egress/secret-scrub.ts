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

export const REDACTED = "[redacted]";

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
  `^(?!(?:[a-z][a-z0-9+.-]*:)?//)(?!(?:${AUTH_SCHEME}\\s+)?\\[redacted\\])(?:bearer\\s+)?(?:\\[redacted\\]|[^\\s,;&"'}\\]]+)`,
  "i",
);
const URL_ASSIGNMENT_VALUE = new RegExp(
  `^(?!(?:[a-z][a-z0-9+.-]*:)?//)(?!(?:${AUTH_SCHEME}\\s+)?\\[redacted\\])(?:bearer\\s+)?(?:\\[redacted\\]|[^\\s,;&"'}\\]#]+)`,
  "i",
);

const URL_USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s?#@]+@/gi;

const NAME_ACRONYM_BOUNDARY = /([A-Z]+)([A-Z][a-z])/g;
const NAME_CAMEL_BOUNDARY = /([a-z0-9])([A-Z])/g;
const NAME_SEPARATOR = /[^a-zA-Z0-9]+/;
const QUANTITY_SUFFIXES = new Set(["count", "counts", "length", "size", "limit", "limits", "total"]);
const SENSITIVE_NAME_WORDS = new Set([
  "secret", "token", "password", "passwd", "pwd", "credential", "authorization", "cookie", "bearer", "jwt", "ssn", "signature", "sig",
]);
const SENSITIVE_NAME_COMPOUNDS = new Set([
  "apikey", "xapikey", "accesskey", "secretkey", "privatekey", "signingkey", "authkey",
  "encryptionkey", "sessionkey", "clientkey", "servicekey", "bearerkey", "authheader",
]);
const SAFE_KEY_QUALIFIERS = new Set(["public", "idempotency", "primary", "cache"]);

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

function nameTokens(name: string): string[] {
  return name
    .replace(NAME_ACRONYM_BOUNDARY, "$1 $2")
    .replace(NAME_CAMEL_BOUNDARY, "$1 $2")
    .split(NAME_SEPARATOR)
    .filter((token) => token.length > 0)
    .map((token) => token.toLowerCase());
}

function isCompoundPair(previous: string | undefined, token: string, next: string | undefined): boolean {
  if (previous === undefined || next === "id" || next === "ids") return false;
  return SENSITIVE_NAME_COMPOUNDS.has(`${previous}${token}`);
}

function hasSensitiveName(tokens: readonly string[]): boolean {
  const paired = tokens.some((token, index) => isCompoundPair(tokens[index - 1], token, tokens[index + 1]));
  return SENSITIVE_NAME_COMPOUNDS.has(tokens.join("")) || paired || tokens.some((token) => SENSITIVE_NAME_WORDS.has(token));
}

function isBareKeyName(tokens: readonly string[], last: string): boolean {
  if (last !== "key" && last !== "keys") return false;
  return !tokens.some((token) => SAFE_KEY_QUALIFIERS.has(token));
}

/** Whether `name` is a secret field: whole sensitive words, secret compounds, or a final `key`/`keys`. */
export function isSecretName(name: string): boolean {
  const tokens = nameTokens(name);
  const last = tokens[tokens.length - 1] ?? "";
  if (last === "" || QUANTITY_SUFFIXES.has(last)) return false;
  if (last === "id" || last === "ids") return false;
  if (hasSensitiveName(tokens)) return true;
  return isBareKeyName(tokens, last);
}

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

function secretValueEnd(value: string, start: number, query: boolean): number | null {
  const pattern = query ? URL_ASSIGNMENT_VALUE : ASSIGNMENT_VALUE;
  const matched = pattern.exec(value.slice(start));
  return matched ? start + matched[0].length : null;
}

function assignmentParts(match: RegExpExecArray) {
  const boundary = match[1] ?? "", name = match[2] ?? "", delimiter = match[3] ?? "";
  return { boundary, name, delimiter, valueStart: match.index + match[0].length };
}

function skipAssignment(head: RegExp, index: number): null {
  head.lastIndex = index;
  return null;
}

function spanOfMatch(value: string, head: RegExp, match: RegExpExecArray): AssignmentSpan | null {
  const { boundary, name, delimiter, valueStart } = assignmentParts(match);
  const skip = match.index + boundary.length + name.length;
  if (!isSecretName(name)) return skipAssignment(head, skip);
  const end = secretValueEnd(value, valueStart, isQueryAssignment(value, boundary, match.index));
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
  return redactAssignments(redactCredentialValues(value));
}

/** A record with a secret-named `name`/`headerName`/`key` and a `value` field is a header or attribute entry. */
export function isSensitiveAttribute(value: object): boolean {
  const record = value as Record<string, unknown>;
  const name = record.name ?? record.headerName ?? record.key;
  return typeof name === "string" && (isSecretName(name) || /^key[-_]/i.test(name)) && "value" in record;
}

/** Own property entries, non-enumerable included, with an Error's inherited name kept first. */
export function propertyEntries(value: object): [string, unknown][] {
  const entries = Object.entries(Object.getOwnPropertyDescriptors(value)).map(
    ([key, descriptor]): [string, unknown] => [key, descriptor.value],
  );
  if (value instanceof Error) entries.unshift(["name", value.name]);
  return entries;
}

export interface TreeRules {
  readonly text: (value: string) => string;
  readonly key?: (key: string) => string;
  readonly field?: (key: string, value: unknown, recurse: () => unknown) => unknown;
  readonly tuple?: (name: string) => unknown;
  readonly attributes?: boolean;
  readonly attributeText?: (value: string) => string;
  readonly preserve?: boolean;
}

/** Traverses an object or array by own property, guarding cycles, with the caller's field policy. */
export function mapCredentialTree(value: unknown, rules: TreeRules, active = new WeakSet()): unknown {
  if (typeof value === "string") return rules.text(value);
  if (typeof value !== "object" || value === null) return value;
  return active.has(value) ? REDACTED : guardedMap(value, rules, active);
}

function guardedMap(value: object, rules: TreeRules, active: WeakSet<object>): unknown {
  active.add(value);
  try {
    const recurse = (item: unknown) => mapCredentialTree(item, rules, active);
    return Array.isArray(value) ? mapTreeArray(value, rules, recurse) : mapTreeRecord(value, rules, recurse);
  } finally {
    active.delete(value);
  }
}

function mapTreeArray(value: readonly unknown[], rules: TreeRules, recurse: (item: unknown) => unknown): unknown {
  if (rules.tuple && value.length === 2 && typeof value[0] === "string" && isSecretName(value[0])) return rules.tuple(value[0]);
  const items = value.map(recurse);
  return rules.preserve !== true || items.some((item, index) => item !== value[index]) ? items : value;
}

function mapTreeRecord(value: object, rules: TreeRules, recurse: (item: unknown) => unknown): unknown {
  const sensitive = rules.attributes === true && isSensitiveAttribute(value);
  let changed = sensitive;
  const entries = propertyEntries(value).map(([key, item]) => {
    const mapped = mapTreeEntry(key, item, rules, recurse, sensitive);
    if (mapped[0] !== key || mapped[1] !== item) changed = true;
    return mapped;
  });
  return treeRecord(value, entries, rules.preserve === true, changed);
}

function mapTreeEntry(key: string, item: unknown, rules: TreeRules, recurse: (item: unknown) => unknown, sensitive: boolean): [string, unknown] {
  const mappedKey = rules.key?.(key) ?? key;
  return [mappedKey, treeItem(key, item, rules, recurse, sensitive)];
}

function sensitiveTreeItem(key: string, item: unknown, rules: TreeRules): unknown {
  if (key === "value") return REDACTED;
  if (!rules.attributeText || typeof item !== "string") return null;
  return key === "name" || key === "headerName" || key === "key" ? rules.attributeText(item) : null;
}

function treeItem(key: string, item: unknown, rules: TreeRules, recurse: (item: unknown) => unknown, sensitive: boolean): unknown {
  const guarded = sensitive ? sensitiveTreeItem(key, item, rules) : null;
  if (guarded !== null) return guarded;
  return rules.field ? rules.field(key, item, () => recurse(item)) : recurse(item);
}

function treeRecord(value: object, entries: [string, unknown][], preserve: boolean, changed: boolean): unknown {
  return !preserve || changed || value instanceof Error ? Object.fromEntries(entries) : value;
}

/**
 * Every non-blank literal is redacted, however short. A length floor here
 * would be an exception to "redact the raw key value" that nothing authorises:
 * a short key is a bad key, not a key that may leak. Blank is the one
 * exclusion, because an empty pattern matches between every character — and
 * `EgressPolicy` already refuses a blank key before a scrub is ever needed.
 */
function literalPatternsOf(secrets: readonly string[]): RegExp[] {
  return secrets
    .map((secret) => secret.trim())
    .filter((secret) => secret.length > 0)
    .map((secret) => new RegExp(escapeForRegex(secret), "g"));
}

export class SecretScrub {
  private readonly patterns: readonly RegExp[];
  readonly redactionTailLength: number;

  constructor(secrets: readonly string[] = []) {
    this.patterns = literalPatternsOf(secrets);
    this.redactionTailLength = Math.max(256, ...secrets.map((secret) => secret.length));
  }

  text(value: string): string {
    const literal = this.patterns.reduce((carried, pattern) => carried.replace(pattern, REDACTED), value);
    return redactCredentialShapes(literal);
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
