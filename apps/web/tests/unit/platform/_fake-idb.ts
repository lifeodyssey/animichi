type Listener = (() => void) | null;
type Handler = ((event: Event) => void) | null;

interface FakeRequest<T = unknown> {
  result: T | undefined;
  error: DOMException | null;
  onsuccess: Listener;
  onerror: Listener;
  onupgradeneeded: Listener;
}

function requestOf<T>(): FakeRequest<T> {
  return { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
}

interface Task {
  readonly request: FakeRequest;
  readonly action: () => unknown;
}

class FakeTransaction {
  oncomplete: Listener = null;
  onabort: Listener = null;
  onerror: Handler = null;
  error: unknown = undefined;
  private readonly data: Map<string, unknown>;
  private readonly tasks: Task[] = [];
  private gate: Promise<void> = Promise.resolve();
  private resolveDone: (() => void) | undefined;
  private processing = false;
  private completed = false;
  private aborted = false;

  constructor(data: Map<string, unknown>, private readonly options: FakeObjectStoreOptions = {}) {
    this.data = data;
  }

  begin(previous: Promise<void>): Promise<void> {
    this.gate = previous;
    const done = new Promise<void>((resolve) => { this.resolveDone = resolve; });
    this.pump();
    return done;
  }

  objectStore(name: string): FakeObjectStore {
    void name;
    return new FakeObjectStore(this, this.data, this.options);
  }

  run<T>(request: FakeRequest<T>, action: () => T): void {
    if (this.aborted || this.completed) return;
    this.tasks.push({ request, action });
    this.pump();
  }

  abort(): void {
    if (this.options.ignoreAbort === true) return;
    this.abortNow();
  }

  private abortNow(): void {
    if (this.aborted || this.completed) return;
    this.aborted = true;
    this.tasks.length = 0;
    this.resolveDone?.();
    this.onabort?.();
  }

  private pump(): void {
    if (this.processing || this.aborted || this.completed) return;
    this.processing = true;
    void this.gate.then(() => {
      if (this.aborted || this.completed) return;
      queueMicrotask(() => { this.processNext(); });
    });
  }

  private processNext(): void {
    if (this.aborted || this.completed) return;
    const task = this.tasks.shift();
    if (task === undefined) {
      this.finish();
      return;
    }
    try {
      task.request.result = task.action();
      task.request.onsuccess?.();
    } catch (error) {
      task.request.error = this.options.errorlessFailures === true
        ? null
        : error instanceof DOMException ? error : new DOMException(String(error));
      task.request.onerror?.();
    }
    queueMicrotask(() => { this.processNext(); });
  }

  private finish(): void {
    if (this.aborted || this.completed) return;
    const failure = this.options.transactionFailure;
    if (failure !== undefined) {
      this.error = failure.error;
      if (failure.kind === "abort") {
        this.abortNow();
        return;
      }
      this.completed = true;
      this.resolveDone?.();
      this.onerror?.(new Event("error"));
      return;
    }
    this.completed = true;
    this.resolveDone?.();
    this.oncomplete?.();
  }
}

interface FakeObjectStoreOptions {
  readonly failRead?: boolean;
  readonly failPut?: boolean;
  readonly errorlessFailures?: boolean;
  readonly ignoreAbort?: boolean;
  readonly transactionFailure?: { readonly kind: "abort" | "error"; readonly error?: unknown };
  readonly failOpen?: boolean;
  readonly openError?: DOMException | null;
  readonly openGate?: Promise<void>;
  readonly onPut?: () => void;
  readonly initialDraft?: unknown;
  readonly initialOutbox?: unknown;
}

class FakeObjectStore {
  private readonly tx: FakeTransaction;
  private readonly data: Map<string, unknown>;
  private readonly options: FakeObjectStoreOptions;

  constructor(tx: FakeTransaction, data: Map<string, unknown>, options: FakeObjectStoreOptions) {
    this.tx = tx;
    this.data = data;
    this.options = options;
  }

  get(key: string): FakeRequest {
    const request = requestOf();
    if (this.options.failRead) {
      this.tx.run(request, () => { throw new Error("read failed"); });
      return request;
    }
    this.tx.run(request, () => this.data.get(key));
    return request;
  }

  put(value: unknown, key: string): FakeRequest {
    this.options.onPut?.();
    if (this.options.failPut) throw new Error("put failed");
    const request = requestOf();
    this.tx.run(request, () => { this.data.set(key, value); return key; });
    return request;
  }

  delete(key: string): FakeRequest {
    const request = requestOf();
    this.tx.run(request, () => { this.data.delete(key); return undefined; });
    return request;
  }
}

class FakeDatabase {
  readonly stores = new Map<string, Map<string, unknown>>();
  readonly objectStoreNames = { contains: (name: string) => this.stores.has(name) };
  private txQueue: Promise<void> = Promise.resolve();
  private readonly options: FakeObjectStoreOptions;

  constructor(options: FakeObjectStoreOptions = {}) {
    this.options = options;
  }

  createObjectStore(name: string): unknown {
    if (!this.stores.has(name)) this.stores.set(name, new Map());
    return this.objectStoreNames;
  }

  data(name: string): Map<string, unknown> {
    const existing = this.stores.get(name);
    if (existing !== undefined) return existing;
    const created = new Map<string, unknown>();
    this.stores.set(name, created);
    return created;
  }

  transaction(storeName: string): FakeTransaction {
    const tx = new FakeTransaction(this.data(storeName), this.options);
    const previous = this.txQueue;
    const done = tx.begin(previous);
    this.txQueue = previous.then(() => done);
    return tx;
  }
}

function seededDatabase(options: FakeObjectStoreOptions): FakeDatabase {
  const db = new FakeDatabase(options);
  if (options.initialDraft !== undefined) db.data("drafts").set("current", options.initialDraft);
  if (options.initialOutbox !== undefined) db.data("outbox").set("outbox", options.initialOutbox);
  return db;
}

/** Minimal IndexedDB factory enough for the GuestStorePort adapter contract. */
export function createFakeIdbFactory(options: FakeObjectStoreOptions = {}): IDBFactory {
  const databases = new Map<string, FakeDatabase>();
  return {
    open: (name: string) => {
      const request = requestOf<FakeDatabase>();
      const db = databases.get(name) ?? seededDatabase(options);
      databases.set(name, db);
      request.result = db;
      const finishOpen = () => {
        if (options.failOpen === true) {
          request.error = options.openError ?? null;
          request.onerror?.();
          return;
        }
        request.onupgradeneeded?.();
        request.onsuccess?.();
      };
      if (options.openGate !== undefined) void options.openGate.then(() => { queueMicrotask(finishOpen); });
      else queueMicrotask(finishOpen);
      return request;
    },
  } as unknown as IDBFactory;
}
