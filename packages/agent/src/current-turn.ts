import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { Entry, Session } from "@earendil-works/pi-agent-core/harness/session";

/** Entries of the current turn: newest first, cut at the last user message. */
export function currentTurn(entries: readonly Entry[]): Entry[] {
  const ordered = [...entries].sort((left, right) => right.seq - left.seq);
  const user = ordered.findIndex((entry) => entry.type === "message" && entry.message.role === "user");
  return user < 0 ? ordered : ordered.slice(0, user);
}

/** The committed branch entries of the current turn, in recency order. */
export async function turnEntries(session: Session, branchName: string, context: Context): Promise<Entry[]> {
  const branch = await session.branch(branchName, context);
  return currentTurn(await branch?.findEntries(undefined, context) ?? []);
}

/** Details of a committed, successful result of the named tool; anything else reads as absent. */
export function committedDetails(entry: Entry, name: string): unknown {
  if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.isError) return undefined;
  return entry.message.toolName === name ? entry.message.details : undefined;
}

/** The id of the newest user message, keying in-flight work so it stays inside one turn. */
export function turnAnchor(entries: readonly Entry[]): string {
  const ordered = [...entries].sort((left, right) => right.seq - left.seq);
  const user = ordered.find((entry) => entry.type === "message" && entry.message.role === "user");
  return user?.id ?? "turn-start";
}
