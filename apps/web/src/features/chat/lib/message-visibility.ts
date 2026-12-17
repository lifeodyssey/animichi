import type { UIMessage } from "ai";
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

/** Whether the message renders anything at all — the ONE judgment the merge
 * and the row share, so a replay can never hide a saved answer behind a block
 * its own rendering would leave empty. Step markers, hidden tool steps and
 * every other non-rendering frame (usage telemetry included) count as
 * invisible; only text that has begun, structured answers and visible tool
 * badges count. */
export function hasVisibleAnswer(message: UIMessage): boolean {
  return message.parts.some((part) => isVisibleToolPart(part) || isVisibleTextPart(part) || part.type === "data-response");
}
