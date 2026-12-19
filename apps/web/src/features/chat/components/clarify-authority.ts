import { clarifyIdOf } from "../lib/clarification-ids";
import type { ConversationRow } from "../lib/conversation-merge";
import type { ClarifyAuthority } from "../selection/use-clarify-pick";
import type { HistoryEntry } from "../use-conversation-history";

/** Row-level verdict on clarify picks, in precedence order:
 *
 * 1. A clarification this session already RESOLVED is dead everywhere —
 *    even on the fresh row its offer arrived on, because `fresh` exists to
 *    cover offers newer than the snapshot, not to resurrect closed ones.
 * 2. Without a trusted verdict (the read is pending or failed) nothing
 *    replayed may pick: absence of evidence is not evidence of absence.
 *    History rows are settled evidence in every state, and a replayed stream
 *    cannot be told from a fresh one by anything the snapshot says.
 * 3. A stream row THIS page opened with its own POST is fresh: its offer
 *    is newer than any snapshot by construction, so the missing verdict
 *    cannot be about it. Replayed operations never enter that set — the
 *    user-row sharing the operation's id is exactly what a stale restore
 *    snapshot always carries, so history presence must never be the test.
 * 4. Otherwise the server's `pending_clarification_id` is the only judge:
 *    a successful pick closes the id in the projection while the replay
 *    keeps offering the original card, so age can never substitute. */
export type VerdictInput = Readonly<{
  pendingClarificationId: number | null;
  trusted: boolean;
  fresh: boolean;
  resolvedIds: ReadonlySet<number>;
  /** Own ids a NEWER own clarification already superseded: the projection
   * can never reopen them, so no verdict — however fresh-looking — may. */
  supersededOwnIds: ReadonlySet<number>;
  /** The newest clarification THIS page's own post produced, while no newer
   * snapshot covers its operation yet: a newer offer than anything the
   * verdict can name, so every card carrying a DIFFERENT id — from history,
   * from a GET replay, from an earlier post — is dead regardless of source.
   * A repeated offer of the SAME id shares interaction rights as always. */
  killId: number | undefined;
}>;

function mayPickOn(input: VerdictInput, clarificationId: number | undefined): boolean {
  if (clarificationId !== undefined && input.resolvedIds.has(clarificationId)) return false;
  if (clarificationId !== undefined && input.supersededOwnIds.has(clarificationId)) return false;
  if (input.killId !== undefined && clarificationId !== input.killId) return false;
  if (!input.trusted) return input.fresh;
  return input.fresh || clarificationId === input.pendingClarificationId;
}

export function createAuthority(input: VerdictInput): ClarifyAuthority {
  return { mayPick: (clarificationId) => mayPickOn(input, clarificationId) };
}

/** The operation this stream row replays, when it commits messages under one. */
export function streamRowOperation(row: Extract<ConversationRow, { kind: "stream" }>): string | undefined {
  return row.messages.find((message) => message.role === "assistant")?.id;
}

/** The clarification ids this stream row's cards carry. */
function rowClarifyIds(row: Extract<ConversationRow, { kind: "stream" }>): readonly number[] {
  return row.messages.flatMap((message) =>
    message.role !== "assistant" ? [] : message.parts.flatMap((part) => {
      const id = part.type === "data-response" ? clarifyIdOf(part.data) : undefined;
      return id === undefined ? [] : [id];
    }));
}

/** One session holds at most ONE open clarification at a time: a newer
 * clarify answer this page itself produced supersedes every older own id,
 * because the server's projection can never reopen what a newer pending
 * offer replaced. Returns the newest own clarify id plus every superseded one. */
function ownOffersOf(row: ConversationRow, isOwnOperation: (operationId: string) => boolean): { ids: readonly number[]; operation: string | undefined } {
  if (row.kind !== "stream") return { ids: [], operation: undefined };
  const operation = streamRowOperation(row);
  if (operation === undefined || !isOwnOperation(operation)) return { ids: [], operation: undefined };
  return { ids: rowClarifyIds(row), operation };
}

export function ownClarifyVerdict(rows: readonly ConversationRow[], isOwnOperation: (operationId: string) => boolean): { latest: number | undefined; latestOperation: string | undefined; superseded: ReadonlySet<number> } {
  const offers = rows.map((row) => ownOffersOf(row, isOwnOperation)).filter((offer) => offer.ids.length > 0);
  const latest = offers.flatMap((offer) => offer.ids).at(-1);
  return { latest, latestOperation: offers.at(-1)?.operation, superseded: new Set(offers.flatMap((offer) => offer.ids).filter((id) => id !== latest)) };
}

/** Whether the trusted snapshot already contains this operation's committed
 * STRUCTURED clarify answer: only then can its verdict speak for the card
 * the stream replays — the same evidence the history guard uses. The
 * operation's opening prose rides the same operation id with
 * `response_data: null` while the model is still working, and a snapshot
 * that caught only those bytes still carries the PREVIOUS verdict. */
export function coversOperation(entries: readonly HistoryEntry[], operationId: string | undefined): boolean {
  return operationId !== undefined && entries.some((entry) =>
    entry.role === "assistant" && entry.operationId === operationId
    && entry.responseData !== undefined && clarifyIdOf(entry.responseData) !== undefined);
}

export interface AuthorityInput {
  readonly row: ConversationRow;
  readonly pendingClarificationId: number | null;
  readonly trusted: boolean;
  readonly resolvedIds: ReadonlySet<number>;
  readonly isOwnOperation: (operationId: string) => boolean;
  readonly latestOwnId: number | undefined;
  readonly supersededOwnIds: ReadonlySet<number>;
  readonly killId: number | undefined;
  readonly covered: boolean;
}

/** The fresh exception, in full: this page's OWN stream row, carrying the
 * NEWEST own clarification — or none competing with it — and not yet covered
 * by the trusted snapshot. An older own id never qualifies, however new the
 * row it rides: the offer it shows was superseded the moment the newer one
 * streamed. A covered row obeys the verdict like any other, because the
 * snapshot it came with already knows the operation's committed answer. */
export function isFreshRow(input: AuthorityInput): boolean {
  if (input.row.kind !== "stream" || input.covered) return false;
  const operation = streamRowOperation(input.row);
  if (operation === undefined || !input.isOwnOperation(operation)) return false;
  const ids = rowClarifyIds(input.row);
  return ids.length === 0 || ids.every((id) => !input.supersededOwnIds.has(id));
}

export function authorityOf(input: AuthorityInput): ClarifyAuthority {
  return createAuthority({ ...input, fresh: isFreshRow(input) });
}
