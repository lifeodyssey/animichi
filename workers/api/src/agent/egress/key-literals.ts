import { isSecretName, literalPatternOf, mapCredentialTree, redactCredentialShapes, redactLiteralForms, REDACTED, type TreeRules } from "./secret-scrub.ts";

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

const NO_STRUCTURAL_KEYS: ReadonlySet<string> = new Set();

function failClosedRules(text: (value: string) => string, structuralKeys: ReadonlySet<string>): TreeRules {
  return {
    text, key: (key) => structuralKeys.has(key) ? key : text(key),
    field: (key, _value, recurse) => isSecretName(key) && !structuralKeys.has(key) ? REDACTED : recurse(),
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
  readonly #pattern: RegExp | null;
  constructor(secrets: readonly string[]) {
    this.#secrets = secrets.map((secret) => secret.trim()).filter((secret) => secret.length > 0);
    this.#forms = [...new Set(this.#secrets.flatMap(storedForms))].sort((left, right) => right.length - left.length);
    this.#pattern = literalPatternOf(this.#forms);
  }
  static union(sets: readonly KeyLiterals[]): KeyLiterals { return new KeyLiterals(sets.flatMap((set) => set.#secrets)); }
  get isEmpty(): boolean { return this.#secrets.length === 0; }
  /** `value` with every form of every key replaced by the redaction marker. */
  text(value: string): string {
    return redactLiteralForms(value, this.#pattern);
  }
  /** `value` with every string inside it redacted, property names included. */
  value(value: unknown): unknown { return mapCredentialTree(value, contentRules((item) => this.text(item))); }
  /** `value` fail-closed for storage: literals, provider key shapes, credential assignments and secret-named fields. */
  failClosedValue(value: unknown): unknown {
    return mapCredentialTree(value, failClosedRules((item) => this.failClosedText(item), NO_STRUCTURAL_KEYS));
  }
  /** `value` with reflected credentials redacted; known structural property names keep their spelling. */
  reflectedValue(value: unknown, structuralKeys: ReadonlySet<string> = NO_STRUCTURAL_KEYS): unknown {
    return mapCredentialTree(value, failClosedRules((item) => this.failClosedText(item), structuralKeys));
  }
  /** `value` with literal keys, provider-shaped keys, URL credentials and credential assignments redacted. */
  failClosedText(value: string): string {
    return this.text(redactCredentialShapes(value));
  }
  /** How many trailing characters of `text` could begin a key. */
  heldTail(text: string): number { return Math.max(0, ...this.#forms.map((form) => partialFormAt(text, form))); }
}
