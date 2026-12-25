import { setupWorker } from "msw/browser";
import type { StartOptions } from "msw/browser";
import { applyMockAuthQuery } from "./auth-source";
import { createMockHandlers } from "./handlers";
import { setDevFieldPhotoSeed } from "../components/field-walk/dev-field-photo-seed";
import { MOCK_FIELD_PHOTO_URLS } from "./data";

export interface DevMockFlags {
  readonly dev: boolean;
  readonly mock: boolean;
}

export interface DevMockHandle {
  stop(): void;
}

const WORKER_START_OPTIONS: StartOptions = {
  serviceWorker: { url: "/mockServiceWorker.js" },
  quiet: true,
  onUnhandledRequest: "bypass",
};

/** Fail closed: both Vite dev mode and the explicit mock flag must hold. */
export function shouldStartDevMock(flags: DevMockFlags): boolean {
  return flags.dev && flags.mock;
}

function defaultFlags(): DevMockFlags {
  return { dev: import.meta.env.DEV, mock: __ANIMICHI_DEV_MOCK__ };
}

async function startBrowserWorker(): Promise<DevMockHandle> {
  if (typeof window === "undefined") return { stop: () => undefined };
  applyMockAuthQuery(window.location.search);
  /* The walk compare and the Act 2 postcard read this seed only in dev-mock
   * mode — registered here, before hydration, so production builds carry no
   * reference to the mock dataset at all. */
  setDevFieldPhotoSeed(MOCK_FIELD_PHOTO_URLS);
  const worker = setupWorker(...createMockHandlers(window.location.origin));
  await worker.start(WORKER_START_OPTIONS);
  return { stop: () => { worker.stop(); } };
}

/**
 * Starts the offline MSW worker before hydration. A no-op outside dev mock
 * mode; production builds fold the client's callsite away entirely.
 */
export async function startDevMock(flags: DevMockFlags = defaultFlags()): Promise<DevMockHandle | undefined> {
  if (!shouldStartDevMock(flags)) return undefined;
  return startBrowserWorker();
}
