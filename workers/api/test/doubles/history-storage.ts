/**
 * An in-memory `Storage` for history-projection tests (#2004).
 *
 * `MemorySessionRepo` hands out `Session` facades, and `Session` does not
 * expose `scanUsage` — so a projection test that must genuinely exercise
 * usage-row joining cannot use it. This double implements `Storage` against
 * plain arrays, validating every commit with the SDK's own
 * `prepareStorageCommit`/`validateCommittedWrites`, and pairs with the
 * exported `StorageBackedSession` so the harness writes real entries and
 * usage rows into it.
 */
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { CommitResult, Entry, EntryScan, EntryStructure, SessionStats, Storage, StorageBranchScan, UsageRow, UsageScan, Write } from "@earendil-works/pi-agent-core/harness/session";
import { prepareStorageCommit, StorageBackedSession, validateCommittedWrites } from "@earendil-works/pi-agent-core/harness/session";
import type { Usage } from "@earendil-works/pi-ai";
import type { ListElement, ListReadOptions, StoredValue, Value, ValueList } from "@earendil-works/pi-agent-core/harness/session";
import { list, resolveListReadOptions, value } from "@earendil-works/pi-agent-core/harness/session";

const physicalKey = (namespace: string, key: string) => `${namespace}\x00${key}`;
function emptyUsage(): Usage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}
function addUsage(left: Usage, right: Usage): Usage {
  const cost = (a: number, b: number) => a + b;
  return { input: left.input + right.input, output: left.output + right.output,
    cacheRead: left.cacheRead + right.cacheRead, cacheWrite: left.cacheWrite + right.cacheWrite,
    totalTokens: left.totalTokens + right.totalTokens,
    cost: { input: cost(left.cost.input, right.cost.input), output: cost(left.cost.output, right.cost.output),
      cacheRead: cost(left.cost.cacheRead, right.cost.cacheRead), cacheWrite: cost(left.cost.cacheWrite, right.cost.cacheWrite),
      total: cost(left.cost.total, right.cost.total) } };
}
function compareKeys(left: string, right: string): number {
  const a = Array.from(left, (c) => c.codePointAt(0) ?? 0), b = Array.from(right, (c) => c.codePointAt(0) ?? 0);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  }
  return a.length - b.length;
}

export class DoubledStorage implements Storage {
  private readonly now: () => number;
  private readonly entries = new Map<string, Entry>();
  private readonly entriesBySeq: Entry[] = [];
  private readonly scalarValues = new Map<string, StoredValue<unknown>>();
  private readonly listValues = new Map<string, { address: ValueList<unknown>; elements: ListElement<unknown>[] }>();
  private readonly usage = new Map<string, UsageRow>();
  private stats: SessionStats = { messageCount: 0, usage: emptyUsage() };
  private nextSeq = 1;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  /** A harness-writable session over this storage; reads go to the storage itself so scanUsage exists. */
  session(metadata: { id: string; createdAt: number; storageVersion: number }) {
    return new StorageBackedSession(metadata, this);
  }

  commit(writes: Write[], _context: Context): Promise<CommitResult> {
    this.assertOpen();
    const result = this.queue.then(() => {
      const prepared = prepareStorageCommit(writes, this.nextSeq, this.now());
      validateCommittedWrites(prepared.writes, this.nextSeq, {
        hasEntryOrUsageId: (id) => this.entries.has(id) || this.usage.has(id),
        hasEntryId: (id) => this.entries.has(id),
      });
      return { ...prepared.result, stats: this.apply(prepared.writes) };
    });
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private apply(writes: ReturnType<typeof prepareStorageCommit>["writes"]): SessionStats {
    for (const write of writes) {
      this.applyOne(write);
      this.nextSeq = write.seq + 1;
    }
    return this.stats;
  }

  private applyOne(write: ReturnType<typeof prepareStorageCommit>["writes"][number]): void {
    if (write.kind === "entry") {
      const { kind: _kind, ...entry } = write;
      this.entries.set(entry.id, entry);
      this.entriesBySeq.push(entry);
      if (entry.type === "message") this.stats = { ...this.stats, messageCount: this.stats.messageCount + 1 };
      return;
    }
    if (write.kind === "usage") {
      const { kind: _kind, ...row } = write;
      this.usage.set(row.id, row);
      this.stats = { ...this.stats, usage: addUsage(this.stats.usage, row.usage) };
      return;
    }
    if (write.kind === "value") {
      if (write.op === "delete") this.scalarValues.delete(physicalKey(write.namespace, write.key));
      else this.scalarValues.set(physicalKey(write.namespace, write.key), { address: value(write.namespace, write.key), value: write.value, seq: write.seq });
      return;
    }
    if (write.op === "delete") {
      this.listValues.delete(physicalKey(write.namespace, write.key));
      return;
    }
    const key = physicalKey(write.namespace, write.key);
    const stored = this.listValues.get(key) ?? { address: list(write.namespace, write.key), elements: [] };
    stored.elements.push({ seq: write.seq, value: write.value });
    this.listValues.set(key, stored);
  }

  getEntries(ids: string[], _context: Context): Promise<Map<string, Entry>> {
    this.assertOpen();
    return Promise.resolve(new Map(ids.flatMap((id) => { const entry = this.entries.get(id); return entry ? [[id, entry] as const] : []; })));
  }

  getValue<T>(address: Value<T>, _context: Context): Promise<StoredValue<T> | undefined> {
    this.assertOpen();
    return Promise.resolve(this.scalarValues.get(physicalKey(address.namespace, address.key)) as StoredValue<T> | undefined);
  }

  scanValues<T>(prefix: Value<T>, _context: Context): Promise<StoredValue<T>[]> {
    this.assertOpen();
    return Promise.resolve([...this.scalarValues.values()]
      .filter((stored) => stored.address.namespace === prefix.namespace && stored.address.key.startsWith(prefix.key))
      .sort((left, right) => compareKeys(left.address.key, right.address.key)) as StoredValue<T>[]);
  }

  readList<T>(address: ValueList<T>, options: ListReadOptions | undefined, _context: Context): Promise<ListElement<T>[]> {
    this.assertOpen();
    const resolved = resolveListReadOptions(options);
    const elements = this.listValues.get(physicalKey(address.namespace, address.key))?.elements ?? [];
    const filtered = elements.filter((element) => resolved.cursor === undefined
      || (resolved.order === "asc" ? element.seq > resolved.cursor.seq : element.seq < resolved.cursor.seq));
    const ordered = resolved.order === "asc" ? filtered : [...filtered].reverse();
    return Promise.resolve(ordered.slice(0, resolved.limit) as ListElement<T>[]);
  }

  scanBranch(query: StorageBranchScan, _context: Context): Promise<Entry[]> {
    this.assertOpen();
    const start = this.entries.get(query.start);
    if (!start) throw new Error(`Unknown branch start: ${query.start}`);
    const path: Entry[] = [start];
    for (let parentId: string | null = start.parentId; parentId !== null;) {
      const parent: Entry | undefined = this.entries.get(parentId);
      if (parent === undefined) throw new Error("Corrupt branch: missing parent");
      path.push(parent);
      parentId = parent.parentId;
    }
    if (query.order === "oldestFirst") path.reverse();
    const stopped: Entry[] = [];
    for (const candidate of path) {
      stopped.push(candidate);
      if (candidate.id === query.stopAtId || candidate.type === query.stopAtType) break;
    }
    const filtered = stopped
      .filter((candidate) => query.type === undefined || candidate.type === query.type)
      .filter((candidate) => query.customType === undefined || candidate.customType === query.customType)
      .filter((candidate) => query.cursor === undefined
        || (query.order === "oldestFirst" ? candidate.seq > query.cursor.seq : candidate.seq < query.cursor.seq));
    return Promise.resolve(query.limit === undefined ? filtered : filtered.slice(0, Math.max(0, query.limit)));
  }

  scanBranchStructure(query: StorageBranchScan, context: Context): Promise<EntryStructure[]> {
    return this.scanBranch(query, context).then((entries) => entries.map((entry) => ({ id: entry.id, parentId: entry.parentId, seq: entry.seq,
      timestamp: entry.timestamp, type: entry.type, ...(entry.customType === undefined ? {} : { customType: entry.customType }) })));
  }

  scanEntries(query: EntryScan, _context: Context): Promise<Entry[]> {
    this.assertOpen();
    const limit = query.limit === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Math.trunc(query.limit));
    const matches = (entry: Entry) => (query.type === undefined || entry.type === query.type)
      && (query.customType === undefined || entry.customType === query.customType)
      && (query.fromSeq === undefined || entry.seq >= query.fromSeq)
      && (query.toSeq === undefined || entry.seq <= query.toSeq);
    const ordered = query.order === "desc" ? [...this.entriesBySeq].reverse() : this.entriesBySeq;
    return Promise.resolve(ordered.filter(matches).slice(0, limit));
  }

  scanUsage(query: UsageScan, _context: Context): Promise<UsageRow[]> {
    this.assertOpen();
    const rows = [...this.usage.values()]
      .filter((row) => query.fromSeq === undefined || row.seq >= query.fromSeq)
      .filter((row) => query.toSeq === undefined || row.seq <= query.toSeq)
      .sort((left, right) => (query.order === "desc" ? right.seq - left.seq : left.seq - right.seq));
    return Promise.resolve(query.limit === undefined ? rows : rows.slice(0, Math.max(0, query.limit)));
  }

  getStats(_context: Context): Promise<SessionStats> {
    this.assertOpen();
    return Promise.resolve(this.stats);
  }

  close(_context: Context): Promise<void> {
    this.closed = true;
    return this.queue;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("DoubledStorage is closed");
  }
}
