import type { Map as MapLibreMap, MapOptions, StyleSpecification } from "maplibre-gl";

export type MapLibreModule = typeof import("maplibre-gl");

export type MapLibreMountContext = Readonly<{
  gl: MapLibreModule;
  map: MapLibreMap;
}>;

export type MapLibreMountOptions = Readonly<{
  attributionControl?: MapOptions["attributionControl"];
  bounds?: MapOptions["bounds"];
  center?: MapOptions["center"];
  container: HTMLElement;
  interactive?: boolean;
  locale?: MapOptions["locale"];
  fitBoundsOptions?: MapOptions["fitBoundsOptions"];
  onError: () => void;
  onLoad?: (context: MapLibreMountContext) => (() => void) | undefined;
  onReady?: () => void;
  registerPmtiles?: boolean;
  style: StyleSpecification;
  zoom?: MapOptions["zoom"];
}>;

export type MapLibreHandle = Readonly<{
  destroy: () => void;
  map: MapLibreMap;
}>;

// v6 moved the tile worker out of the main bundle and locates it at runtime via
// `new URL('./maplibre-gl-worker.mjs', import.meta.url)`. That specifier is not
// statically analysable, so Vite never emits the asset and every sourced map
// stalls on a 404 worker. Point MapLibre at the copy Vite does emit; `?worker&url`
// rather than `?url` so the worker's `maplibre-gl-shared.mjs` sibling ships too.
// `import.meta.env.SSR` is a build-time constant so Rollup drops all browser-only
// maplibre-gl and CSS imports from server chunks.
const loadBrowserMapLibre = async (): Promise<MapLibreModule> => {
  if (import.meta.env.SSR) throw new Error("MapLibre can only mount in a browser");
  const [gl, { default: workerUrl }] = await Promise.all([
    import("maplibre-gl"),
    import("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"),
    import("maplibre-gl/dist/maplibre-gl.css"),
  ]);
  gl.setWorkerUrl(workerUrl);
  return gl;
};

let pmtilesRegistration: Promise<void> | undefined;

const installPmtiles = async (gl: MapLibreModule): Promise<void> => {
  if (import.meta.env.SSR) return;
  const { Protocol } = await import("pmtiles");
  gl.addProtocol("pmtiles", new Protocol({ metadata: true }).tile);
};

// Cache the in-flight promise, not a boolean: a flag set before the dynamic
// import resolves lets a concurrent mount build a map while the protocol is
// still missing, and a flag left true after a failed import would skip
// registration for the rest of the session. Awaiting the shared promise
// serialises callers; clearing it on failure keeps the next mount retryable.
const registerPmtilesProtocol = (gl: MapLibreModule): Promise<void> => {
  if (import.meta.env.SSR) return Promise.resolve();
  pmtilesRegistration ??= installPmtiles(gl).catch((error: unknown) => {
    pmtilesRegistration = undefined;
    throw error;
  });
  return pmtilesRegistration;
};

// MapLibre v5 rejects path-relative sprite/glyphs URLs ("must be absolute") and
// fires an error event that would otherwise tear the map down; resolve them
// against the page origin at mount time so styles stay origin-agnostic. String
// concat, not `new URL`: the glyphs template braces must survive un-encoded.
const absolutize = (url: string): string =>
  url.startsWith("/") ? `${window.location.origin}${url}` : url;

const resolveStyleAssetUrls = (style: StyleSpecification): StyleSpecification => ({
  ...style,
  ...(typeof style.sprite === "string" ? { sprite: absolutize(style.sprite) } : {}),
  ...(style.glyphs ? { glyphs: absolutize(style.glyphs) } : {}),
});

const mapOptions = (options: MapLibreMountOptions): MapOptions => ({
  container: options.container,
  style: resolveStyleAssetUrls(options.style),
  ...cameraOptions(options),
  ...(options.interactive === undefined ? {} : { interactive: options.interactive }),
  ...(options.locale === undefined ? {} : { locale: options.locale }),
  ...(options.attributionControl === undefined ? {} : { attributionControl: options.attributionControl }),
});

const cameraOptions = (options: MapLibreMountOptions): Partial<MapOptions> => ({
  ...(options.bounds === undefined ? {} : { bounds: options.bounds }),
  ...(options.fitBoundsOptions === undefined ? {} : { fitBoundsOptions: options.fitBoundsOptions }),
  ...(options.center === undefined ? {} : { center: options.center }),
  ...(options.zoom === undefined ? {} : { zoom: options.zoom }),
});

const browserOnly = (): void => {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error("MapLibre can only mount in a browser");
  }
};

const ignoreError = (_error: unknown): void => undefined;

/** MapLibre v5 opens compact attribution on narrow maps and only a drag re-collapses it. */
const collapseAttribution = (map: MapLibreMap): void => {
  const control = map.getContainer().querySelector(".maplibregl-ctrl-attrib");
  control?.classList.remove("maplibregl-compact-show");
  control?.removeAttribute("open");
};

const bestEffort = (action: () => void): void => {
  try {
    action();
  } catch (error) {
    ignoreError(error);
  }
};

const removeMap = (map: MapLibreMap, releaseProtocolLease: (() => void) | undefined): void => {
  try {
    bestEffort(() => { map.remove(); });
  } finally {
    releaseProtocolLease?.();
  }
};

const removeListeners = (map: MapLibreMap, onError: () => void, onLoad: () => void): void => {
  bestEffort(() => { map.off("error", onError); });
  bestEffort(() => { map.off("load", onLoad); });
};

interface DisposeOptions {
  readonly loadCleanup: (() => void) | undefined;
  readonly map: MapLibreMap;
  readonly onError: () => void;
  readonly onLoad: () => void;
  readonly releaseProtocolLease?: () => void;
}

const dispose = (options: DisposeOptions): void => {
  removeListeners(options.map, options.onError, options.onLoad);
  bestEffort(() => { options.loadCleanup?.(); });
  removeMap(options.map, options.releaseProtocolLease);
};

interface ListenerOptions {
  readonly map: MapLibreMap;
  readonly onError: () => void;
  readonly onLoad: () => void;
  readonly releaseProtocolLease?: () => void;
}

const installListeners = (options: ListenerOptions): void => {
  try {
    options.map.on("error", options.onError);
    options.map.on("load", options.onLoad);
  } catch (error) {
    removeMap(options.map, options.releaseProtocolLease);
    throw error;
  }
};

interface MapLifecycleOptions {
  readonly gl: MapLibreModule;
  readonly map: MapLibreMap;
  readonly onError: () => void;
  readonly onLoad?: (context: MapLibreMountContext) => (() => void) | undefined;
  readonly onReady?: () => void;
  readonly releaseProtocolLease?: () => void;
}

class MapLifecycle implements MapLibreHandle {
  readonly map: MapLibreMap;
  private isActive = true;
  private failed = false;
  private loaded = false;
  private loadCleanup: (() => void) | undefined;
  private readonly options: MapLifecycleOptions;

  constructor(options: MapLifecycleOptions) {
    this.map = options.map;
    this.options = options;
    installListeners({ ...options, onError: this.reportError, onLoad: this.reportReady });
  }

  private readonly reportError = (): void => {
    if (!this.isActive || this.failed) return;
    this.failed = true;
    try {
      this.options.onError();
    } finally {
      this.destroy();
    }
  };

  private readonly handleReady = (): void => {
    bestEffort(() => { collapseAttribution(this.map); });
    const cleanup = this.options.onLoad?.({ gl: this.options.gl, map: this.map });
    this.loadCleanup = typeof cleanup === "function" ? cleanup : undefined;
    this.loaded = true;
    this.options.onReady?.();
  };

  private readonly reportReady = (): void => {
    if (!this.isActive || this.failed || this.loaded) return;
    try { this.handleReady(); } catch { this.reportError(); }
  };

  private readonly dispose = (): void => {
    dispose({
      loadCleanup: this.loadCleanup,
      map: this.map,
      onError: this.reportError,
      onLoad: this.reportReady,
      releaseProtocolLease: this.options.releaseProtocolLease,
    });
  };

  readonly destroy = (): void => {
    if (!this.isActive) return;
    this.isActive = false;
    this.dispose();
  };
}

const createMap = (gl: MapLibreModule, options: MapLibreMountOptions): MapLibreMap => {
  return new gl.Map(mapOptions(options));
};

export const mountMapLibre = async (options: MapLibreMountOptions): Promise<MapLibreHandle> => {
  if (import.meta.env.SSR) throw new Error("MapLibre can only mount in a browser");
  browserOnly();
  const gl = await loadBrowserMapLibre();
  if (options.registerPmtiles) await registerPmtilesProtocol(gl);
  const map = createMap(gl, options);
  return new MapLifecycle({ ...options, gl, map });
};

interface Attachment {
  isActive: boolean;
  handle: MapLibreHandle | null;
}

const storeHandle = (attachment: Attachment, handle: MapLibreHandle): void => {
  if (!attachment.isActive) {
    handle.destroy();
    return;
  }
  attachment.handle = handle;
};

const reportAttachmentFailure = (attachment: Attachment, options: MapLibreMountOptions): void => {
  if (attachment.isActive) options.onError();
};

/** Bridge async MapLibre setup into React's synchronous effect cleanup contract. */
export const attachMapLibre = (options: MapLibreMountOptions): (() => void) => {
  const attachment: Attachment = { isActive: true, handle: null };
  void mountMapLibre(options)
    .then((handle) => { storeHandle(attachment, handle); })
    .catch(() => { reportAttachmentFailure(attachment, options); });
  return () => {
    attachment.isActive = false;
    attachment.handle?.destroy();
  };
};
