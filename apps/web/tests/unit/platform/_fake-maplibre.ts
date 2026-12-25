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
  readonly layers: Map<string, { readonly id: string; paint?: Record<string, unknown> }>;
  readonly paintCalls: { readonly layer: string; readonly property: string; readonly value: unknown }[];
  readonly flyToCalls: unknown[];
  readonly fitBoundsCalls: { readonly bounds: unknown; readonly options: unknown }[];
  resizeCalls: number;
  zoom: number;
  removed: number;
  emit(type: string): void;
}

export const fakeMapState: { instances: FakeMapRecord[]; throwOnConstruct?: boolean } = { instances: [] };

class FakeMap implements FakeMapRecord {
  readonly options: unknown;
  readonly addedLayers: { readonly id: string; readonly beforeId: string | undefined }[] = [];
  readonly sources = new Map<string, FakeSource>();
  readonly layers = new Map<string, { readonly id: string; paint?: Record<string, unknown> }>();
  readonly paintCalls: { readonly layer: string; readonly property: string; readonly value: unknown }[] = [];
  readonly flyToCalls: unknown[] = [];
  readonly fitBoundsCalls: { readonly bounds: unknown; readonly options: unknown }[] = [];
  resizeCalls = 0;
  zoom = 0;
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

  getLayer(id: string): { readonly id: string; paint?: Record<string, unknown> } | undefined {
    return this.layers.get(id);
  }

  setPaintProperty(layer: string, property: string, value: unknown): void {
    this.paintCalls.push({ layer, property, value });
    const target = this.layers.get(layer);
    if (target?.paint !== undefined) target.paint[property] = value;
  }

  addLayer(layer: { id: string; paint?: Record<string, unknown> }, beforeId?: string): void {
    this.layers.set(layer.id, layer);
    this.addedLayers.push({ id: layer.id, beforeId });
  }

  flyTo(options: unknown): void {
    this.flyToCalls.push(options);
  }

  fitBounds(bounds: unknown, options?: unknown): void {
    this.fitBoundsCalls.push({ bounds, options });
  }

  resize(): void {
    this.resizeCalls += 1;
  }

  getZoom(): number {
    return this.zoom;
  }

  getStyle(): { layers: { id: string; type: string }[] } {
    return { layers: [] };
  }
}

class FakeMarker {
  readonly element: HTMLElement;
  constructor(options: { element: HTMLElement }) { this.element = options.element; }
  setLngLat(): this { return this; }
  addTo(): this { document.body.appendChild(this.element); return this; }
  remove(): void { this.element.remove(); }
}

export const maplibreModule = {
  Map: FakeMap,
  Marker: FakeMarker,
  setWorkerUrl: () => undefined,
  addProtocol: () => undefined,
};

export function resetFakeMaps(): void {
  fakeMapState.instances.length = 0;
  fakeMapState.throwOnConstruct = false;
  for (const marker of document.querySelectorAll("[data-map-pin]")) marker.remove();
}
