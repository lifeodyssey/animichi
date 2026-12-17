import type { ChatStatus } from "ai";
import { useMemo, useRef } from "react";
import { clarifyIdOf } from "../lib/clarification-ids";
import { routeDocumentKey, supersededFlags } from "../lib/supersession";
import { mergeConversation } from "../lib/conversation-merge";
import type { ConversationRow } from "../lib/conversation-merge";
import { classifyFailure } from "../lib/error-classifier";
import { isIntentOnly } from "../data-parts";
import type { ChatDict } from "../i18n";
import { historyReplayCopy } from "../history-replay-copy";
import type { ConversationHistoryStatus, HistoryEntry } from "../use-conversation-history";
import type { ChatUIMessage } from "../use-chat-session";
import { ClarifyAuthorityProvider } from "../selection/use-clarify-pick";
import type { ClarifyAuthority } from "../selection/use-clarify-pick";
import { MESSAGE_LIST_CLASS, MessageText, MessageTurn } from "./MessagePresentation";
import { DataPartCard } from "./DataPartCard";
import { HistoryRestoreNotice } from "./HistoryRestoreNotice";
import { MessageRow } from "./MessageRow";

/**
 * Whether a settled history card shows the answer's own message: only then
 * may the transcript bubble drop its copy. Fallback branches (D1/D2/D5/D6)
 * never render the message, and the intent-first skeleton frame does not
 * either, so their scrubbed text must survive as the bubble.
 */
export function cardShowsMessage(data: HistoryEntry["responseData"]): boolean {
  if (data === undefined || isIntentOnly(data)) return false;
  const state = classifyFailure({ kind: "envelope", part: data });
  return state === undefined || state === "D3";
}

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
type VerdictInput = Readonly<{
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

function rowAuthority(input: VerdictInput): ClarifyAuthority {
  return { mayPick: (clarificationId) => mayPickOn(input, clarificationId) };
}

/** The operation this stream row replays, when it commits messages under one. */
function streamRowOperation(row: Extract<ConversationRow, { kind: "stream" }>): string | undefined {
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

function ownClarifyVerdict(rows: readonly ConversationRow[], isOwnOperation: (operationId: string) => boolean): { latest: number | undefined; latestOperation: string | undefined; superseded: ReadonlySet<number> } {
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
function coversOperation(entries: readonly HistoryEntry[], operationId: string | undefined): boolean {
  return operationId !== undefined && entries.some((entry) =>
    entry.role === "assistant" && entry.operationId === operationId
    && entry.responseData !== undefined && clarifyIdOf(entry.responseData) !== undefined);
}

type HistoryRowProps = Readonly<{ entry: HistoryEntry; dict: ChatDict; superseded: boolean; authority: ClarifyAuthority }>;

/** An answer with a structured record replays the same card the stream showed,
 * settled. The transcript text rides the card when the card shows that very
 * message; any other content keeps its bubble — degraded branches included. */
function HistoryRow({ entry, dict, superseded, authority }: HistoryRowProps) {
  const ridesCard = entry.responseData !== undefined && cardShowsMessage(entry.responseData) && entry.responseData.message === entry.content;
  return <MessageTurn role={entry.role}>
    {entry.content.trim() && !ridesCard ? <MessageText text={entry.content} /> : null}
    {entry.responseData === undefined ? null : <ClarifyAuthorityProvider authority={authority}><DataPartCard data={entry.responseData} dict={dict} superseded={superseded} pending={false} retryable={false} /></ClarifyAuthorityProvider>}
  </MessageTurn>;
}

type RowSlots = Readonly<{ key: string; data: unknown }>[];

function streamSlots(row: Extract<ConversationRow, { kind: "stream" }>): RowSlots {
  return row.messages.flatMap((message) => {
    if (message.role !== "assistant") return [];
    const visible = message.parts.filter((part) => !part.type.startsWith("tool-") && part.type !== "dynamic-tool");
    return visible.flatMap((part, index) =>
      part.type === "data-response" ? [{ key: `${message.id}:${part.type}:${String(index)}`, data: part.data }] : []);
  });
}

function slotsOf(rows: readonly ConversationRow[]): RowSlots {
  return rows.flatMap((row) => row.kind === "history"
    ? row.entry.responseData === undefined ? [] : [{ key: row.key, data: row.entry.responseData }]
    : streamSlots(row));
}

function supersededKeys(rows: readonly ConversationRow[]): ReadonlySet<string> {
  const slots = slotsOf(rows);
  const flags = supersededFlags(slots.map((slot) => routeDocumentKey(slot.data)));
  return new Set(slots.filter((_, index) => flags[index] === true).map((slot) => slot.key));
}

/** Supersession reads only the document keys, so the set keeps a stable
 * identity while text chunks stream; the set is held stable until the keys change. */
interface SupersededHeld {
  readonly key: string;
  readonly set: ReadonlySet<string>;
}

function useMergedSupersededKeys(rows: readonly ConversationRow[]): ReadonlySet<string> {
  const key = rows.map((row) => row.kind === "history"
    ? `${row.key}:${row.entry.responseData === undefined ? "" : (routeDocumentKey(row.entry.responseData) ?? "")}`
    : `${row.key}:${String(row.messages.length)}:${slotsOf([row]).map((slot) => routeDocumentKey(slot.data) ?? "").join(",")}`).join("|");
  const held = useRef<SupersededHeld | null>(null);
  if (held.current === null || held.current.key !== key) held.current = { key, set: supersededKeys(rows) };
  return held.current.set;
}

function lastStreamRow(rows: readonly ConversationRow[]): Extract<ConversationRow, { kind: "stream" }> | undefined {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind === "stream") return row;
  }
  return undefined;
}

function lastStreamMessageId(rows: readonly ConversationRow[]): string | undefined {
  const row = lastStreamRow(rows);
  return row && [...row.messages].reverse().find((message) => message.parts.length > 0)?.id;
}

export interface ConversationListProps {
  readonly entries?: readonly HistoryEntry[];
  readonly messages: readonly ChatUIMessage[];
  readonly dict: ChatDict;
  readonly status: ChatStatus;
  /** The server's verdict on the open clarification, from the same snapshot
   * as `entries`; `null` whenever the snapshot names none — or none was
   * read — and a settled row then never picks. */
  readonly pendingClarificationId?: number | null;
  /** Clarifications this session already resolved: dead on every card. */
  readonly resolvedIds?: ReadonlySet<number>;
  /** Whether an operation's stream came from THIS page's own POST. */
  readonly isOwnOperation?: (operationId: string) => boolean;
  readonly historyStatus?: ConversationHistoryStatus;
  readonly settledDurationMs?: number;
  readonly sessionId?: string;
  readonly onRetry?: () => void;
}

/* `entries` here is the caller's `shown` — always a defined array, even for
 * a sessionless page — so none of these reads needs a fallback of its own. */
interface NoticeProps {
  readonly entries: readonly HistoryEntry[];
  readonly messages: readonly ChatUIMessage[];
  readonly dict: ChatDict;
  readonly historyStatus: ConversationListProps["historyStatus"];
  readonly onRetry?: () => void;
}

function NoticeAndEmpty({ entries, messages, dict, historyStatus, onRetry }: NoticeProps) {
  const copy = historyReplayCopy(dict.locale);
  const status = historyStatus ?? "success";
  const empty = entries.length === 0 && messages.length === 0 && status === "success";
  return <>
    {status === "loading" || status === "error" ? <HistoryRestoreNotice dict={dict} status={status} hasEntries={entries.length > 0} onRetry={onRetry} /> : null}
    {empty ? <p className="text-sm leading-6 text-muted-fg">{copy.empty}</p> : null}
  </>;
}

/** The one conversation list (E1): history rows and stream messages merged in
 * commit order, with the previous-version rule computed over the merged whole
 * — never per half. Stream rows hold the SDK's message objects by reference:
 * the SDK mutates them in place as chunks land, so the rows must share the
 * live array's identities rather than a snapshot of them. */
function useMergedRows(entries: readonly HistoryEntry[], messages: readonly ChatUIMessage[]): readonly ConversationRow[] {
  return useMemo(() => mergeConversation(entries, messages), [entries, messages]);
}

interface RowViewProps {
  readonly row: ConversationRow;
  readonly dict: ChatDict;
  readonly supersededKeys: ReadonlySet<string>;
  readonly status: ChatStatus;
  readonly lastId: string | undefined;
  readonly settledDurationMs?: number;
  readonly authority: ClarifyAuthority;
}

function RowView({ row, dict, supersededKeys, status, lastId, settledDurationMs, authority }: RowViewProps) {
  if (row.kind === "history") return <HistoryRow entry={row.entry} dict={dict} superseded={supersededKeys.has(row.key)} authority={authority} />;
  return <ClarifyAuthorityProvider authority={authority}>{row.messages.filter((message) => message.parts.length > 0).map((message) =>
    <MessageRow key={message.id} message={message} isLast={message.id === lastId} dict={dict} status={status} settledDurationMs={settledDurationMs} supersededKeys={supersededKeys} />)}</ClarifyAuthorityProvider>;
}

interface AuthorityInput {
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
function isFreshRow(input: AuthorityInput): boolean {
  if (input.row.kind !== "stream" || input.covered) return false;
  const operation = streamRowOperation(input.row);
  if (operation === undefined || !input.isOwnOperation(operation)) return false;
  const ids = rowClarifyIds(input.row);
  return ids.length === 0 || ids.every((id) => !input.supersededOwnIds.has(id));
}

function authorityOf(input: AuthorityInput): ClarifyAuthority {
  return rowAuthority({ ...input, fresh: isFreshRow(input) });
}

interface RowListProps {
  readonly rows: readonly ConversationRow[];
  /** The trusted snapshot's rows: coverage for a replayed operation. */
  readonly entries: readonly HistoryEntry[];
  readonly dict: ChatDict;
  readonly supersededKeys: ReadonlySet<string>;
  readonly status: ChatStatus;
  readonly lastId: string | undefined;
  readonly settledDurationMs?: number;
  readonly sessionId?: string;
  readonly pendingClarificationId: number | null;
  readonly trusted: boolean;
  readonly resolvedIds: ReadonlySet<number>;
  readonly isOwnOperation: (operationId: string) => boolean;
}

function rowAuthorityInput(row: ConversationRow, props: RowListProps, verdict: ReturnType<typeof ownClarifyVerdict>, killId: number | undefined): AuthorityInput {
  return { row, pendingClarificationId: props.pendingClarificationId, trusted: props.trusted, resolvedIds: props.resolvedIds, isOwnOperation: props.isOwnOperation,
    latestOwnId: verdict.latest, supersededOwnIds: verdict.superseded, killId,
    covered: props.trusted && row.kind === "stream" && coversOperation(props.entries, streamRowOperation(row)) };
}

function RowList({ rows, ...props }: RowListProps) {
  if (rows.length === 0) return null;
  const verdict = ownClarifyVerdict(rows, props.isOwnOperation);
  /* The kill verdict is active exactly while no trusted snapshot has caught
   * up with the operation that produced the newest own offer: once history
   * covers it, the server's own `pending_clarification_id` is the authority
   * again and nothing needs the client-side guard. */
  const coveredLatest = props.trusted && coversOperation(props.entries, verdict.latestOperation);
  const killId = verdict.latest !== undefined && !coveredLatest ? verdict.latest : undefined;
  return <ol key={props.sessionId} className={`chat-conversation ${MESSAGE_LIST_CLASS}`}>
    {rows.map((row) => <RowView key={row.key} row={row} dict={props.dict} supersededKeys={props.supersededKeys} status={props.status} lastId={props.lastId} settledDurationMs={props.settledDurationMs}
      authority={authorityOf(rowAuthorityInput(row, { rows, ...props }, verdict, killId))} />)}
  </ol>;
}

function useMergedConversation(shown: readonly HistoryEntry[], messages: readonly ChatUIMessage[]) {
  const rows = useMergedRows(shown, messages);
  const supersededKeys = useMergedSupersededKeys(rows);
  const lastId = useMemo(() => lastStreamMessageId(rows), [rows]);
  return { rows, supersededKeys, lastId };
}

function isBareList(shown: readonly HistoryEntry[], rows: readonly ConversationRow[], historyStatus: ConversationHistoryStatus | undefined): boolean {
  return shown.length === 0 && rows.length === 0 && (historyStatus === undefined || historyStatus === "idle");
}

function headingOf(shown: readonly HistoryEntry[], copy: { readonly heading: string }) {
  return shown.length > 0 ? <p className="text-xs font-medium leading-5 text-muted-fg">{copy.heading}</p> : null;
}

interface ListSectionProps extends RowListProps {
  readonly shown: readonly HistoryEntry[];
  readonly messages: readonly ChatUIMessage[];
  readonly historyStatus: ConversationHistoryStatus | undefined;
  readonly onRetry?: () => void;
}

function ListSection({ shown, messages, historyStatus, onRetry, ...rowProps }: ListSectionProps) {
  const copy = historyReplayCopy(rowProps.dict.locale);
  return <section className="relative grid w-full min-w-0 gap-5 text-fg" aria-label={copy.heading}>
    {headingOf(shown, copy)}
    <NoticeAndEmpty entries={shown} messages={messages} dict={rowProps.dict} historyStatus={historyStatus} onRetry={onRetry} />
    <RowList {...rowProps} />
  </section>;
}

export function ConversationList({ entries, messages, dict, status, pendingClarificationId, resolvedIds, isOwnOperation, historyStatus, settledDurationMs, sessionId, onRetry }: ConversationListProps) {
  const shown = historyStatus === "idle" ? [] : (entries ?? []);
  const merged = useMergedConversation(shown, messages);
  if (isBareList(shown, merged.rows, historyStatus)) return null;
  return <ListSection shown={shown} messages={messages} historyStatus={historyStatus} onRetry={onRetry}
    rows={merged.rows} entries={shown} dict={dict} supersededKeys={merged.supersededKeys} status={status}
    lastId={merged.lastId} settledDurationMs={settledDurationMs} sessionId={sessionId}
    pendingClarificationId={pendingClarificationId ?? null} trusted={historyStatus === "success"}
    resolvedIds={resolvedIds ?? EMPTY_RESOLUTIONS} isOwnOperation={isOwnOperation ?? NEVER_OWNED} />;
}

const EMPTY_RESOLUTIONS: ReadonlySet<number> = new Set();
const NEVER_OWNED = (): boolean => false;
