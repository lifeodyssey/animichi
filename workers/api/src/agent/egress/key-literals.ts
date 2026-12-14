import {
  escapeForRegex, isSecretName, mapCredentialTree, redactCredentialShapes, redactCredentialValues, REDACTED, type TreeRules,
} from "./secret-scrub.ts";

/** The key as written, and as written inside a JSON string. */
function storedForms(secret: string): string[] {
  const escaped = JSON.stringify(secret).slice(1, -1);
  return escaped === secret ? [secret] : [escaped, secret];
}

/** How many trailing characters of `text` begin `form`, short of all of it. */
function partialFormAt(text: string, form: string): number {
  for (let length = Math.min(form.length - 1, text.length); length > 0; length -= 1) {
    if (text.endsWith(form.slice(0, length))) return length;
  }
  return 0;
}

function delimitedLiteralText(value: string, form: string): string {
  const pattern = new RegExp(`(^|[^a-zA-Z0-9])${escapeForRegex(form)}(?![a-zA-Z0-9])`, "g");
  return value.replace(pattern, `$1${REDACTED}`);
}

function withDelimitedForms(value: string, forms: readonly string[]): string {
  return forms.reduce((carried, form) => delimitedLiteralText(carried, form), value);
}

function reflectedFieldText(value: string, forms: readonly string[]): string {
  return withDelimitedForms(redactCredentialShapes(value), forms);
}

function isCredentialReflectionField(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-zA-Z0-9]/g, "");
  return normalized === "baseurl" || normalized === "url" || normalized === "uri" || normalized === "endpoint";
}

function contentRules(text: (value: string) => string): TreeRules {
  return { text, key: text };
}

function failClosedRules(text: (value: string) => string): TreeRules {
  return {
    text, key: text, field: (key, _value, recurse) => isSecretName(key) ? REDACTED : recurse(),
    tuple: (name) => [text(name), REDACTED], attributes: true, attributeText: text, preserve: true,
  };
}

function reflectedField(key: string, value: unknown, fieldText: (value: string) => string, recurse: () => unknown): unknown {
  if (isSecretName(key)) return REDACTED;
  if (isCredentialReflectionField(key) && typeof value === "string") return fieldText(value);
  return recurse();
}

function reflectedRules(identityText: (value: string) => string, fieldText: (value: string) => string, attributeText: (value: string) => string): TreeRules {
  return {
    text: identityText, field: (key, value, recurse) => reflectedField(key, value, fieldText, recurse),
    tuple: (name) => [identityText(name), REDACTED], attributes: true, attributeText, preserve: true,
  };
}

/**
 * The BYOK keys bound to a session's operations: the literals a stored write never holds. A session without a bound
 * key, or whose writes never hold it, stores exactly what it stored before.
 */
export class KeyLiterals {
  static readonly NONE = new KeyLiterals([]);
  readonly #secrets: readonly string[];
  readonly #forms: readonly string[];
  constructor(secrets: readonly string[]) {
    this.#secrets = secrets.map((secret) => secret.trim()).filter((secret) => secret.length > 0);
    this.#forms = [...new Set(this.#secrets.flatMap(storedForms))].sort((left, right) => right.length - left.length);
  }
  static union(sets: readonly KeyLiterals[]): KeyLiterals { return new KeyLiterals(sets.flatMap((set) => set.#secrets)); }
  get isEmpty(): boolean { return this.#secrets.length === 0; }
  /** `value` with every form of every key replaced by the redaction marker. */
  text(value: string): string {
    return this.#forms.reduce((carried, form) => carried.split(form).join(REDACTED), value);
  }
  /** `value` with every string inside it redacted, property names included. */
  value(value: unknown): unknown { return mapCredentialTree(value, contentRules((item) => this.text(item))); }
  /** `value` fail-closed for storage: literals, provider key shapes, credential assignments and secret-named fields. */
  failClosedValue(value: unknown): unknown {
    return mapCredentialTree(value, failClosedRules((item) => this.failClosedText(item)));
  }
  /** `value` with reflected credentials redacted while identity fields keep their committed shape. */
  reflectedValue(value: unknown): unknown {
    const field = (item: string) => reflectedFieldText(item, this.#forms);
    return mapCredentialTree(value, reflectedRules(redactCredentialValues, field, (item) => this.failClosedText(item)));
  }
  /** `value` with literal keys, provider-shaped keys, URL credentials and credential assignments redacted. */
  failClosedText(value: string): string { return redactCredentialShapes(this.text(value)); }
  /** How many trailing characters of `text` could begin a key. */
  heldTail(text: string): number { return Math.max(0, ...this.#forms.map((form) => partialFormAt(text, form))); }
}
