import { isSecretName, mapCredentialTree, redactCredentialShapes, REDACTED, type TreeRules } from "./secret-scrub.ts";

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

function contentRules(text: (value: string) => string): TreeRules {
  return { text, key: text };
}

function failClosedRules(text: (value: string) => string): TreeRules {
  return {
    text, key: text, field: (key, _value, recurse) => isSecretName(key) ? REDACTED : recurse(),
    tuple: (name) => [text(name), REDACTED], attributes: true, attributeText: text, preserve: true,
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
  /** `value` with reflected credentials redacted; stored-record-restoration keeps known identity fields exact. */
  reflectedValue(value: unknown): unknown { return this.failClosedValue(value); }
  /** `value` with literal keys, provider-shaped keys, URL credentials and credential assignments redacted. */
  failClosedText(value: string): string { return redactCredentialShapes(this.text(value)); }
  /** How many trailing characters of `text` could begin a key. */
  heldTail(text: string): number { return Math.max(0, ...this.#forms.map((form) => partialFormAt(text, form))); }
}
