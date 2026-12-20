import { ChatResponseDataPart } from "@animichi/contract";
import { sanitizePersistedOriginUrls } from "@animichi/contract/anitabi-display";
import type { UIMessageChunk } from "ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Entry } from "@earendil-works/pi-agent-core/harness/session";
import type { SecretScrub, ScrubbableValue } from "../egress/secret-scrub.ts";

export const SAFE_FAILURE = "Something went wrong. Please try again.";
// `byok` matches material keys (`byok_key`, `x-byok-base-url`) only because they name it in the key; the
// billing-tier label `payer: "byok"` is a value, not a key, and crosses the boundary untouched (#2004).
const PRIVATE_FIELD = /secret|authorization|api.?key|token|password|credential|byok|private.?key|source_ref|result_ref|execution|frozenSummary|executedFacts|closure/i;

/** Only JSON primitives cross the view boundary; credentials and internal handles never do. */
export function publicValue(value: unknown, scrub: SecretScrub): ScrubbableValue {
  if (typeof value === "string") return scrub.text(value);
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map((item: unknown) => publicValue(item, scrub));
  if (typeof value !== "object") return null;
  return Object.fromEntries(Object.entries(value).filter(([key, item]) => item !== undefined && !PRIVATE_FIELD.test(key)).map(([key, item]: [string, unknown]) => [key, publicValue(item, scrub)]));
}

export function publicAnswerFields({ intent, status, message, data, success, ui, generated_title }: ChatResponseDataPart) {
  return { intent, status, message, data, success, ui, generated_title };
}

export function responseChunks(details: unknown, sessionId: string, scrub: SecretScrub): UIMessageChunk[] {
  const parsed = ChatResponseDataPart.safeParse(sanitizePersistedOriginUrls(domainPayload(details)));
  if (!parsed.success) return [{ type: "error", errorText: SAFE_FAILURE }];
  const answer = publicAnswerFields(parsed.data);
  const allowed = publicValue({ ...answer, session_id: sessionId }, scrub);
  return [{ type: "data-response", id: "response", data: { intent: answer.intent } }, { type: "data-response", id: "response", data: allowed }];
}

export function messageText(message: AgentMessage): string {
  if (!("content" in message)) return "";
  if (!Array.isArray(message.content)) return typeof message.content === "string" ? message.content : "";
  return message.content.flatMap((part) => part.type === "text" ? part.text : []).join("");
}

export function entryAnswer(entry: Entry, sessionId: string, scrub: SecretScrub): UIMessageChunk[] {
  if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.toolName !== "respond" || entry.message.isError) return [];
  return responseChunks(entry.message.details, sessionId, scrub);
}

/** A partial-sync turn ends with a tool-side answer; presentation unwraps it like a respond result. */
export function closurePayload(details: unknown): unknown {
  if (!details || typeof details !== "object" || Array.isArray(details)) return undefined;
  const closure: unknown = Reflect.get(details, "closure");
  const persistedClosure = sanitizePersistedOriginUrls(closure);
  return ChatResponseDataPart.safeParse(persistedClosure).success ? persistedClosure : undefined;
}

/** Presentation drops internal envelope fields and native annotations before reading domain details. */
export function domainPayload(details: unknown): unknown {
  if (!details || typeof details !== "object" || Array.isArray(details)) return details;
  const { session: _session, route_history: _routes, debug: _debug, errors: _errors,
    execution: _execution, frozenSummary: _summary, executedFacts: _facts, ...payload } = details as Record<string, unknown>;
  return payload;
}
