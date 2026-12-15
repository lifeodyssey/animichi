// Shared credential name policy and cycle-safe tree traversal for BYOK scrubbing.

export const REDACTED = "[redacted]";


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

