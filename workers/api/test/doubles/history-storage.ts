/**
 * In-memory Storage for history projection tests (#2004). The SDK's Session facade
 * lacks scanUsage, so these tests drive StorageBackedSession over this store and
 * read usage through Storage. The SDK prepares and validates every commit.
 */
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { CommittedWrite, Entry, EntryScan, EntryStructure, ListElement, ListReadOptions, SessionStats, Storage, StorageBranchScan, StoredValue, UsageRow, UsageScan, Value, ValueList, Write } from "@earendil-works/pi-agent-core/harness/session";
import { prepareStorageCommit, resolveListReadOptions, validateCommittedWrites, value } from "@earendil-works/pi-agent-core/harness/session";
import type { Usage } from "@earendil-works/pi-ai";

export class DoubledStorage implements Storage {
  private readonly records = new HistoryRecords();

  constructor(private readonly options: { now?: () => number } = {}) {}

  commit(writes: Write[], _context: Context) {
    return this.records.commit(writes, this.options.now ?? Date.now);
  }

  getEntries(ids: string[], _context: Context) {
    return this.records.read(() => this.records.entries.get(ids));
  }

  getValue<T>(address: Value<T>, _context: Context) {
    return this.records.read(() => this.records.values.get(address));
  }

  scanValues<T>(prefix: Value<T>, _context: Context) {
    return this.records.read(() => this.records.values.scan(prefix));
  }

  readList<T>(address: ValueList<T>, options: ListReadOptions | undefined, _context: Context) {
    return this.records.read(() => this.records.values.readList(address, options));
  }

  scanBranch(query: StorageBranchScan, _context: Context) {
    return this.records.read(() => this.records.entries.branch(query));
  }

  scanBranchStructure(query: StorageBranchScan, _context: Context) {
    return this.records.read(() => this.records.entries.branch(query).map(entryStructure));
  }

  scanEntries(query: EntryScan, _context: Context) {
    return this.records.read(() => this.records.entries.scan(query));
  }

  scanUsage(query: UsageScan, _context: Context) {
    return this.records.read(() => this.records.usage.scan(query));
  }

  getStats(_context: Context) {
    return this.records.read(() => this.records.stats());
  }

  close(_context: Context) {
    return this.records.close();
  }
}

/** Serialize commits so validation sees all previous writes before assigning new sequences. */
class HistoryRecords {
  readonly entries = new HistoryEntries();
  readonly values = new HistoryValues();
  readonly usage = new HistoryUsage();
  private nextSeq = 1;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  commit(writes: Write[], now: () => number) {
    this.assertOpen();
    const result = this.queue.then(() => this.apply(writes, now()));
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  read<T>(query: () => T): Promise<T> {
    this.assertOpen();
    return Promise.resolve(query());
  }

  close(): Promise<void> {
    this.closed = true;
    return this.queue;
  }

  stats(): SessionStats {
    return { messageCount: this.entries.messageCount, usage: this.usage.total };
  }

  private apply(writes: Write[], timestamp: number) {
    const prepared = prepareStorageCommit(writes, this.nextSeq, timestamp);
    validateCommittedWrites(prepared.writes, this.nextSeq, {
      hasEntryOrUsageId: (id) => this.entries.has(id) || this.usage.has(id),
      hasEntryId: (id) => this.entries.has(id),
    });
    for (const write of prepared.writes) this.record(write);
    this.nextSeq += prepared.writes.length;
    return { ...prepared.result, stats: this.stats() };
  }

  private record(write: CommittedWrite): void {
    if (write.kind === "entry") this.entries.append(write);
    else if (write.kind === "usage") this.usage.append(write);
    else this.values.apply(write);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("DoubledStorage is closed");
  }
}

class HistoryEntries {
  private readonly records = new Map<string, Entry>();
  messageCount = 0;

  has(id: string): boolean {
    return this.records.has(id);
  }

  append({ kind: _kind, ...entry }: Extract<CommittedWrite, { kind: "entry" }>): void {
    this.records.set(entry.id, entry);
    if (entry.type === "message") this.messageCount++;
  }

  get(ids: string[]): Map<string, Entry> {
    return new Map(ids.flatMap((id) => {
      const entry = this.records.get(id);
      return entry ? [[id, entry] as const] : [];
    }));
  }

  scan(query: EntryScan): Entry[] {
    const entries = [...this.records.values()];
    if (query.order === "desc") entries.reverse();
    const limit = query.limit === undefined ? undefined : Math.max(0, Math.trunc(query.limit));
    return entries.filter((entry) => matchesType(entry, query) && withinSequence(entry, query)).slice(0, limit);
  }

  branch(query: StorageBranchScan): Entry[] {
    const path = this.ancestry(query.start);
    if (query.order === "oldestFirst") path.reverse();
    const stop = path.findIndex((entry) => entry.id === query.stopAtId || entry.type === query.stopAtType);
    const candidates = stop === -1 ? path : path.slice(0, stop + 1);
    const limit = query.limit === undefined ? undefined : Math.max(0, query.limit);
    return candidates.filter((entry) => matchesType(entry, query) && afterBranchCursor(entry, query)).slice(0, limit);
  }

  private ancestry(startId: string): Entry[] {
    let entry = this.records.get(startId);
    if (!entry) throw new Error(`Unknown branch start: ${startId}`);
    const path: Entry[] = [];
    while (entry.parentId !== null) {
      path.push(entry);
      entry = this.records.get(entry.parentId);
      if (!entry) throw new Error("Corrupt branch: missing parent");
    }
    return [...path, entry];
  }
}

function entryStructure({ id, parentId, seq, timestamp, type, customType }: Entry): EntryStructure {
  return { id, parentId, seq, timestamp, type, ...(customType === undefined ? {} : { customType }) };
}

function matchesType(entry: Entry, query: Pick<EntryScan, "type" | "customType">): boolean {
  return (query.type === undefined || entry.type === query.type)
    && (query.customType === undefined || entry.customType === query.customType);
}

function afterBranchCursor({ seq }: Entry, { cursor, order }: StorageBranchScan): boolean {
  return cursor === undefined || (order === "oldestFirst" ? seq > cursor.seq : seq < cursor.seq);
}

function withinSequence({ seq }: Entry | UsageRow, { fromSeq, toSeq }: Pick<EntryScan, "fromSeq" | "toSeq">): boolean {
  return (fromSeq === undefined || seq >= fromSeq) && (toSeq === undefined || seq <= toSeq);
}

class HistoryValues {
  private readonly scalars = new Map<string, StoredValue<unknown>>();
  private readonly lists = new Map<string, ListElement<unknown>[]>();

  apply(write: Extract<CommittedWrite, { kind: "value" | "list" }>): void {
    const key = physicalKey(write.namespace, write.key);
    if (write.kind === "list") {
      this.applyList(key, write);
    } else if (write.op === "delete") {
      this.scalars.delete(key);
    } else {
      this.scalars.set(key, { address: value(write.namespace, write.key), value: write.value, seq: write.seq });
    }
  }

  get<T>(address: Value<T>): StoredValue<T> | undefined {
    return this.scalars.get(physicalKey(address.namespace, address.key)) as StoredValue<T> | undefined;
  }

  scan<T>(prefix: Value<T>): StoredValue<T>[] {
    return [...this.scalars.values()]
      .filter(({ address }) => address.namespace === prefix.namespace && address.key.startsWith(prefix.key))
      .sort((left, right) => compareKeys(left.address.key, right.address.key)) as StoredValue<T>[];
  }

  readList<T>(address: ValueList<T>, options: ListReadOptions | undefined): ListElement<T>[] {
    const { cursor, order, limit } = resolveListReadOptions(options);
    const elements = this.lists.get(physicalKey(address.namespace, address.key)) ?? [];
    const filtered = elements.filter(({ seq }) => cursor === undefined || (order === "asc" ? seq > cursor.seq : seq < cursor.seq));
    if (order === "desc") filtered.reverse();
    return filtered.slice(0, limit) as ListElement<T>[];
  }

  private applyList(key: string, write: Extract<CommittedWrite, { kind: "list" }>): void {
    if (write.op === "delete") {
      this.lists.delete(key);
      return;
    }
    const elements = this.lists.get(key) ?? [];
    elements.push({ seq: write.seq, value: write.value });
    this.lists.set(key, elements);
  }
}

const physicalKey = (namespace: string, key: string) => `${namespace}\x00${key}`;

function compareKeys(left: string, right: string): number {
  const a = Array.from(left, (c) => c.codePointAt(0) ?? 0), b = Array.from(right, (c) => c.codePointAt(0) ?? 0);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  }
  return a.length - b.length;
}

class HistoryUsage {
  private readonly records = new Map<string, UsageRow>();
  total = emptyUsage();

  has(id: string): boolean {
    return this.records.has(id);
  }

  append({ kind: _kind, ...row }: Extract<CommittedWrite, { kind: "usage" }>): void {
    this.records.set(row.id, row);
    this.total = addUsage(this.total, row.usage);
  }

  scan(query: UsageScan): UsageRow[] {
    const rows = [...this.records.values()].filter((row) => withinSequence(row, query));
    if (query.order === "desc") rows.reverse();
    return rows.slice(0, query.limit === undefined ? undefined : Math.max(0, query.limit));
  }
}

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
