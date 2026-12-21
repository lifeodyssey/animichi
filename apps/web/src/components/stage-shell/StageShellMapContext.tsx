/**
 * `StageShellMapContext` — the persistent stage host of the v4 workbench
 * shell (FE-T3C). The shell layout (`routes/_stage.tsx`) mounts ONE canvas
 * node inside this context's slot; because the layout never unmounts while
 * the visitor moves between its children, the same `PointMapCanvas` element
 * instance survives workbench navigation without remounting — the exact
 * requirement the `_stage.tsx` pathless layout exists for.
 *
 * The context carries the rendered node, not a component factory: the owner
 * of the canvas state (the session runtime) renders it once, and the slot
 * here only re-parents the same element. `display: contents` keeps the slot
 * itself out of the box tree, so the canvas's host layout is the shell's
 * grid, not the slot's.
 */

import type { ReactNode } from "react";
import { createContext, useContext } from "react";

const StageShellMapContext = createContext<ReactNode>(null);

export function StageShellMapProvider({ canvas, children }: Readonly<{ canvas: ReactNode; children: ReactNode }>) {
  return <StageShellMapContext.Provider value={canvas}>{children}</StageShellMapContext.Provider>;
}

/** The persistent canvas element, or null when the host provided none. */
export function useStageShellMap(): ReactNode {
  return useContext(StageShellMapContext);
}

/** The shell's canvas region: re-parents the one persistent canvas node. */
export function StageMapSlot({ label }: Readonly<{ label: string }>) {
  const canvas = useStageShellMap();
  return <div role="region" aria-label={label} className="contents">{canvas}</div>;
}
