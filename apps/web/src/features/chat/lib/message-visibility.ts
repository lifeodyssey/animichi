import type { UIMessage } from "ai";
import { isIntentOnly, parseChatDataPart } from "../data-parts";
import { HIDDEN_TOOL_STEPS } from "../tool-steps-i18n";

type Part = UIMessage["parts"][number];
export type ToolPart = Extract<Part, { toolCallId: string }>;

export function isToolPart(part: Part): part is ToolPart {
  return part.type.startsWith("tool-") || part.type === "dynamic-tool";
}

/** The parts `MessageRow`'s body renders: everything that is not a tool call
 * (text, structured answers). Step markers render nothing on their own. */
export function nonToolParts(message: UIMessage): readonly Part[] {
  return message.parts.filter((part) => !isToolPart(part));
}

/** A tool step the rail shows. Hidden steps — agent plumbing such as
 * `translate_anime_title` — are filtered before any component sees them. */
export function isVisibleToolPart(part: Part): part is ToolPart {
  return isToolPart(part) && !HIDDEN_TOOL_STEPS.has(part.type.replace(/^tool-/, ""));
}

/** A `text-start` frame creates its part with an EMPTY string before the
 * first delta lands; that part renders nothing yet, so it must not cover a
 * saved answer any more than a hidden tool frame may. */
function isVisibleTextPart(part: Part): boolean {
  return part.type === "text" && part.text.length > 0;
}

/** Whether the message renders anything at all — skeletons included: a
 * bare `text-start` or an intent-only `data-response` is a working surface
 * the user SEES, so rows render it and the merge gives it the stage. Step
 * markers, hidden tool steps and every other non-rendering frame (usage
 * telemetry included) still count as invisible. */
export function rendersAnything(message: UIMessage): boolean {
  return message.parts.some((part) => isVisibleToolPart(part) || part.type === "text" || part.type === "data-response");
}

/** Whether the message shows what the answer actually IS: text that has
 * begun, a visible tool badge, or a structured answer with real payload.
 * The intent-first skeleton frame — a bare `{intent}` `data-response` —
 * is working, not the answer, so a replay cut right after it must never
 * replace the transcript's saved answer. An unparseable payload is the
 * fallback card, which does show real content. */
function showsStructuredAnswer(part: Part): boolean {
  if (part.type !== "data-response") return false;
  const parsed = parseChatDataPart(part.data);
  /* unparseable payloads render the fallback card, which IS real content. */
  return parsed === null || !isIntentOnly(parsed);
}

export function hasVisibleAnswer(message: UIMessage): boolean {
  return message.parts.some((part) => isVisibleToolPart(part) || isVisibleTextPart(part) || showsStructuredAnswer(part));
}
