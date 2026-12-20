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

class FakeTransaction {
  private pending = 0;
  oncomplete: Listener = null;
  onabort: Listener = null;
  onerror: Handler = null;
  private readonly db: FakeDatabase;
  private readonly storeName: string;

  constructor(db: FakeDatabase, storeName: string) {
    this.db = db;
    this.storeName = storeName;
  }

  objectStore(name: string): FakeObjectStore {
    return new FakeObjectStore(this, this.db.store(name, this.storeName));
  }

  run<T>(request: FakeRequest<T>, action: () => T): void {
    this.pending += 1;
    queueMicrotask(() => {
      try {
        request.result = action();
        request.onsuccess?.();
      } catch (error) {
        request.error = error instanceof DOMException ? error : new DOMException(String(error));
        request.onerror?.();
      } finally {
        this.pending -= 1;
        if (this.pending === 0) this.oncomplete?.();
      }
    });
  }

  store(_txName: string, storeName: string): Map<string, unknown> {
    return this.db.data(storeName);
  }
}

class FakeObjectStore {
  private readonly tx: FakeTransaction;
  private readonly data: Map<string, unknown>;

  constructor(tx: FakeTransaction, data: Map<string, unknown>) {
    this.tx = tx;
    this.data = data;
  }

  get(key: string): FakeRequest {
    const request = requestOf();
    this.tx.run(request, () => this.data.get(key));
    return request;
  }

  put(value: unknown, key: string): FakeRequest {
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

  createObjectStore(name: string): unknown {
    if (!this.stores.has(name)) this.stores.set(name, new Map());
    return this.objectStoreNames;
  }

  store(_name: string, storeName: string): Map<string, unknown> {
    return this.data(storeName);
  }

  data(name: string): Map<string, unknown> {
    const existing = this.stores.get(name);
    if (existing !== undefined) return existing;
    const created = new Map<string, unknown>();
    this.stores.set(name, created);
    return created;
  }

  transaction(storeName: string): FakeTransaction {
    this.data(storeName);
    return new FakeTransaction(this, storeName);
  }
}

/** Minimal IndexedDB factory enough for the GuestStorePort adapter contract. */
export function createFakeIdbFactory(): IDBFactory {
  const databases = new Map<string, FakeDatabase>();
  return {
    open: (name: string) => {
      const request = requestOf<FakeDatabase>();
      const db = databases.get(name) ?? new FakeDatabase();
      databases.set(name, db);
      request.result = db;
      queueMicrotask(() => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  } as unknown as IDBFactory;
}
