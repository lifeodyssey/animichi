type Listener = () => void;

interface FakeSource {
  readonly id: string;
  readonly type: string;
  data: unknown;
  setData: (data: unknown) => Promise<FakeSource>;
}

export interface FakeMapRecord {
  readonly options: unknown;
  readonly addedLayers: { readonly id: string; readonly beforeId: string | undefined }[];
  readonly sources: Map<string, FakeSource>;
  readonly layers: Map<string, unknown>;
  readonly flyToCalls: unknown[];
  readonly fitBoundsCalls: unknown[];
  removed: number;
  emit(type: string): void;
}

export const fakeMapState: { instances: FakeMapRecord[]; throwOnConstruct?: boolean } = { instances: [] };

class FakeMap implements FakeMapRecord {
  readonly options: unknown;
  readonly addedLayers: { readonly id: string; readonly beforeId: string | undefined }[] = [];
  readonly sources = new Map<string, FakeSource>();
  readonly layers = new Map<string, unknown>();
  readonly flyToCalls: unknown[] = [];
  readonly fitBoundsCalls: unknown[] = [];
  removed = 0;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(options: unknown) {
    if (fakeMapState.throwOnConstruct === true) throw new Error("webgl unavailable");
    this.options = options;
    fakeMapState.instances.push(this);
    queueMicrotask(() => { this.emit("load"); });
  }

  on(type: string, listener: Listener): this {
    const current = this.listeners.get(type) ?? [];
    current.push(listener);
    this.listeners.set(type, current);
    return this;
  }

  off(type: string, listener: Listener): this {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener));
    return this;
  }

  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }

  remove(): void {
    this.removed += 1;
  }

  getSource(id: string): FakeSource | undefined {
    return this.sources.get(id);
  }

  addSource(id: string, source: { type: string; data: unknown }): void {
    const entry: FakeSource = {
      id, type: source.type, data: source.data,
      setData: (data: unknown) => { entry.data = data; return Promise.resolve(entry); },
    };
    this.sources.set(id, entry);
  }

  getLayer(id: string): unknown {
    return this.layers.get(id);
  }

  addLayer(layer: { id: string }, beforeId?: string): void {
    this.layers.set(layer.id, layer);
    this.addedLayers.push({ id: layer.id, beforeId });
  }

  flyTo(options: unknown): void {
    this.flyToCalls.push(options);
  }

  fitBounds(bounds: unknown): void {
    this.fitBoundsCalls.push(bounds);
  }
}

export const maplibreModule = { Map: FakeMap };

export function resetFakeMaps(): void {
  fakeMapState.instances.length = 0;
  fakeMapState.throwOnConstruct = false;
}
