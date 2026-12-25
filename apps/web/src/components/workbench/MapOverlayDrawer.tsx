/**
 * `MapOverlayDrawer` — the slide-over map sheet for tablet (`768–1023px`) and
 * full-screen map sheet for mobile (`320–767px`). Mounted ONLY when the
 * visitor explicitly opens the map below `1024px`, guaranteeing only ONE live
 * `PointMapCanvas` instance ever mounts across the entire app. Closes cleanly
 * on Escape, backdrop click, or the `44×44px` close button.
 */

import { useEffect } from "react";
import type { ReactNode } from "react";
import type { WorkbenchCopy } from "./workbench-copy";

export type MapOverlayDrawerProps = Readonly<{
  open: boolean;
  copy: WorkbenchCopy;
  onClose: () => void;
  children: ReactNode;
}>;

function useEscapeClose(open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [open, onClose]);
}

function DrawerHeader({ copy, onClose }: Readonly<{ copy: WorkbenchCopy; onClose: () => void }>) {
  return (
    <header className="flex shrink-0 items-center justify-between border-b-[length:var(--hairline)] border-separator bg-washi px-4 py-2">
      <h2 className="m-0 font-display text-lg font-semibold text-ink">{copy.mapDrawerTitle}</h2>
      <button type="button" onClick={onClose} aria-label={copy.closeMapButton} className="ui-tap-icon v4-focus-ring grid size-11 place-items-center rounded-full border-0 bg-surface-subtle text-ink hover:bg-fill">
        <span aria-hidden="true">×</span>
      </button>
    </header>
  );
}

export function MapOverlayDrawer({ open, copy, onClose, children }: MapOverlayDrawerProps) {
  useEscapeClose(open, onClose);
  if (!open) return null;
  return (
    <div role="dialog" aria-modal="true" aria-label={copy.mapDrawerTitle} className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[2px] md:items-center md:justify-center lg:hidden" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="flex h-full w-full flex-col bg-washi shadow-postcard md:h-[min(720px,92dvh)] md:w-[min(680px,94vw)] md:overflow-hidden md:rounded-[18px]"><DrawerHeader copy={copy} onClose={onClose} /><div className="relative min-h-0 flex-1 overflow-hidden">{children}</div></div>
    </div>
  );
}
