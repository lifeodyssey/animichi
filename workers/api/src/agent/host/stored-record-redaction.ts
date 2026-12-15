import type { NewEntry } from "@earendil-works/pi-agent-core/harness/session";
import type { KeyLiterals } from "../egress/key-literals.ts";
import { mapCredentialTree } from "../egress/credential-tree.ts";
import { operationInputSchema } from "./operation-tool-settings.ts";

/**
 * Redacts the bound key literals from the content of a stored pi record and keeps its identity fields as committed,
 * because pi looks identity up and compares it. Every field a record kind does not name as identity is content.
 */
type Redaction = (value: unknown, literals: KeyLiterals) => unknown;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function freeText(value: unknown, literals: KeyLiterals): unknown {
  const text = (item: string) => literals.failClosedText(item);
  return mapCredentialTree(value, { text, key: text });
}

const content: Redaction = (value, literals) => freeText(value, literals);
const NO_RULES = new Map<string, Redaction>();

/** `kept` fields stay, a field with a rule follows it, and every other field is content. */
function redactFields(value: unknown, literals: KeyLiterals, kept: ReadonlySet<string>, rules: ReadonlyMap<string, Redaction>): unknown {
  if (!isRecord(value)) return content(value, literals);
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, kept.has(key) ? field : (rules.get(key) ?? content)(field, literals)]));
}

/** The fields that have a rule, each redacted by it. */
function redactNamed(value: unknown, literals: KeyLiterals, rules: ReadonlyMap<string, Redaction>): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, rules.get(key)?.(field, literals) ?? field]));
}

const BLOCK_IDENTITY = new Set(["type", "id", "name", "textSignature", "thinkingSignature", "thoughtSignature", "namespace", "redacted", "mimeType", "data"]);
const MESSAGE_IDENTITY = new Set(["role", "timestamp", "api", "provider", "model", "responseModel", "responseId", "providerThinkingLevel",
  "usage", "stopReason", "rawStopReason", "endTurn", "deferred", "toolCallId", "toolName", "isError", "customType", "display",
  "exitCode", "cancelled", "truncated", "excludeFromContext", "fromId", "tokensBefore", "toolsAdded", "toolsRemoved"]);
const ENTRY_IDENTITY = new Set(["id", "parentId", "seq", "timestamp", "type", "customType", "terminate", "tokensBefore", "usage", "fromHook", "fromId"]);

/** A text, thinking, tool-call or image block, its content redacted. */
export const redactBlock: Redaction = (block, literals) => redactFields(block, literals, BLOCK_IDENTITY, NO_RULES);
const redactContent: Redaction = (blocks, literals) => Array.isArray(blocks) ? blocks.map((block: unknown) => redactBlock(block, literals)) : content(blocks, literals);
const MESSAGE_RULES = new Map<string, Redaction>([["content", redactContent]]);
/** Any AgentMessage: its content blocks, error text, details and summaries are content. */
export const redactMessage: Redaction = (message, literals) => redactFields(message, literals, MESSAGE_IDENTITY, MESSAGE_RULES);
const redactMessages: Redaction = (messages, literals) => Array.isArray(messages) ? messages.map((message: unknown) => redactMessage(message, literals)) : messages;
const ENTRY_RULES = new Map<string, Redaction>([["message", redactMessage], ["retainedTail", redactMessages]]);

/** The entry with its content redacted. */
export function redactEntry(entry: NewEntry, literals: KeyLiterals): NewEntry {
  return redactFields(entry, literals, ENTRY_IDENTITY, ENTRY_RULES) as NewEntry;
}

const RETRY_TEXT = new Map<string, Redaction>([["errorMessage", content]]);
const ERROR_TEXT = new Map<string, Redaction>([["message", content], ["details", content]]);
const RESULT_TEXT = new Map<string, Redaction>([["error", (error, literals) => redactNamed(error, literals, ERROR_TEXT)]]);
const PREPARATION_TEXT = new Map<string, Redaction>([["messagesToSummarize", redactMessages], ["turnPrefixMessages", redactMessages],
  ["retainedTail", redactMessages], ["messages", redactMessages], ["previousSummary", content], ["fileOps", content]]);
const TOOL_OUTPUT_TEXT = new Map<string, Redaction>([["content", redactContent], ["details", content]]);
const PENDING_MESSAGE = new Map<string, Redaction>([["payload", redactMessage]]);
const PENDING_CUSTOM = new Map<string, Redaction>([["payload", content]]);

/** A staged entry: a message payload is a message, a custom payload is content. */
const redactPendingEntry: Redaction = (pending, literals) =>
  redactNamed(pending, literals, isRecord(pending) && pending.type === "message" ? PENDING_MESSAGE : PENDING_CUSTOM);

/** pi's values by namespace, each with the rule that redacts its content. */
const VALUE_RULES = new Map<string, Redaction>([
  ["pi.op.state", (state, literals) => redactNamed(state, literals, RETRY_TEXT)],
  ["pi.result", (record, literals) => redactNamed(record, literals, RESULT_TEXT)],
  ["pi.op.preparation", (preparation, literals) => redactNamed(preparation, literals, PREPARATION_TEXT)],
  ["pi.pending.tool_output", (snapshot, literals) => redactNamed(snapshot, literals, TOOL_OUTPUT_TEXT)],
  ["pi.pending.entry", redactPendingEntry],
  ["pi.op.tool_args", content],
  ["pi.op.tool_memo", content],
  ["pi.session.name", content],
  ["pi.entry.label", content],
]);

/** pi's values stored as committed, each with the reason. */
const STORED_AS_COMMITTED = new Map<string, string>([
  ["pi.branch.tip", "an entry id, no message content"],
  ["pi.lane.state", "operation and entry ids, no message content"],
]);

/**
 * pi values whose identity fields must keep their committed shape while reflected credentials are scrubbed — with
 * bound keys or without them. Generic key-name rewriting here would corrupt model ids and operation ids.
 */
export const REFLECTED_VALUE_NAMESPACES: ReadonlySet<string> = new Set(["pi.lane.config", "pi.op.meta"]);

type IdentityPath = readonly string[];
const MODEL_IDENTITY: readonly IdentityPath[] = [["model", "provider"], ["model", "modelId"]];
const REFLECTED_IDENTITY_PATHS: ReadonlyMap<string, readonly IdentityPath[]> = new Map([
  ["pi.lane.config", [...MODEL_IDENTITY, ["thinkingLevel"], ["activeToolNames"]]],
  ["pi.op.meta", [...MODEL_IDENTITY, ["operationId"], ["lane"], ["sourceTipId"], ["startedAt"], ["intent", "promptEntryIds"], ["intent", "kind"]]],
]);

const LANE_CONFIG_KEYS: ReadonlySet<string> = new Set(["model", "provider", "modelId", "thinkingLevel", "activeToolNames"]);
const OPERATION_META_KEYS: ReadonlySet<string> = new Set([...LANE_CONFIG_KEYS, "operationId", "lane", "sourceTipId",
  "startedAt", "intent", "kind", "promptEntryIds", "customInstructions", "targetId", "summarize", "label",
  "usage", "inputTokens", "outputTokens", "totalTokens", "input", "output", "cacheRead", "cacheWrite", "cost", "total"]);
const REFLECTED_STRUCTURAL_KEYS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["pi.lane.config", LANE_CONFIG_KEYS],
  ["pi.op.meta", OPERATION_META_KEYS],
]);

function restoreIdentityPath(source: unknown, target: unknown, path: IdentityPath): void {
  const [head, ...tail] = path;
  if (head === undefined || !isRecord(target) || !isRecord(source)) return;
  if (tail.length === 0) {
    if (head in source) target[head] = source[head];
    return;
  }
  restoreIdentityPath(source[head], target[head], tail);
}

function redactReflected(namespace: string, value: unknown, literals: KeyLiterals): unknown {
  const redacted = literals.reflectedValue(value, REFLECTED_STRUCTURAL_KEYS.get(namespace));
  for (const path of REFLECTED_IDENTITY_PATHS.get(namespace) ?? []) restoreIdentityPath(value, redacted, path);
  return redacted;
}

/**
 * Application-owned native values with a strict schema rule kept apart from the pi SDK namespace enumeration. Only
 * verified structured fields survive, so a bound key's literal is never substituted into JSON property names.
 */
const APPLICATION_VALUE_RULES = new Map<string, Redaction>([
  ["animichi.operation.input", (value, literals) => {
    const parsed = operationInputSchema.safeParse(value);
    return parsed.success ? parsed.data : literals.failClosedValue(value);
  }],
]);

/** Every pi SDK value namespace with reviewed handling: a redaction rule, reflected scrub, or a reason to keep it. */
export const REVIEWED_VALUE_NAMESPACES: ReadonlySet<string> = new Set([
  ...VALUE_RULES.keys(), ...STORED_AS_COMMITTED.keys(), ...REFLECTED_VALUE_NAMESPACES,
]);

/** The value set at `namespace`, with its content redacted. */
export function redactValue(namespace: string, value: unknown, literals: KeyLiterals): unknown {
  const application = APPLICATION_VALUE_RULES.get(namespace);
  if (application) return application(value, literals);
  const rule = VALUE_RULES.get(namespace);
  if (rule) return rule(value, literals);
  if (REFLECTED_VALUE_NAMESPACES.has(namespace)) return redactReflected(namespace, value, literals);
  return STORED_AS_COMMITTED.has(namespace) ? value : literals.failClosedValue(value);
}
