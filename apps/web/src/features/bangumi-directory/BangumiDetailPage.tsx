/**
 * `BangumiDetailPage` — the composition wrapper of `/anime/$bangumiId`. It
 * owns the directory read, the controlled selection state, the handoff
 * navigation into `/chat` and the scroll memory of the inner directory list;
 * the view underneath stays pure-props. The list scrolls inside its own
 * overflow container, which the router's window scroll restoration cannot
 * reach, so the position is kept in a module-level store keyed by Bangumi
 * id: navigate away and back, and the directory remounts at the slice the
 * visitor was reading.
 */

import { useNavigate } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { useBangumiDirectory } from "../../api/hooks/use-bangumi-directory";
import { useLocale } from "../../i18n/LocaleProvider";
import { BangumiDetailView } from "./BangumiDetailView";
import { directoryCopyFor } from "./copy";
import { handoffSearchOf } from "./lib/handoff";
import { pruneSelection } from "./lib/selection";
import { projectDirectoryRows, type HueDerivation } from "./lib/projection";
import type { DirectoryLocale, PointSelection } from "./lib/types";

export type BangumiDetailPageProps = Readonly<{
  bangumiId: string;
  /** The one canonical hue derivation, supplied by the route composition. */
  hueFor: HueDerivation;
  /** Controlled selection, when the composition layer owns it (needed when
   * a sibling chrome concern must read the count — the shell-capsule handoff
   * lives outside the feature by layering). Uncontrolled inside otherwise. */
  selection?: readonly string[];
  onSelectionChange?: (ids: readonly string[]) => void;
}>;

/* The directory's scroll memory, keyed by Bangumi id. Module-level because
 * the position must survive the page's unmount on navigation; keyed because
 * two works never share one reading position. Memory only — a fresh tab
 * starts at the top, which is the honest cold start. */
const scrollMemoryPx = new Map<string, number>();

/* The initial position is read exactly once per mount: a live read would
 * re-fire the restore effect on every scroll and pin the list in a loop.
 * `useState` is the stable read — on remount after navigation the initializer
 * runs again and finds the position the last visit left behind. */
function useScrollMemory(bangumiId: string): { readonly initialScrollTopPx: number; readonly onScrollChange: (px: number) => void } {
  const [initialScrollTopPx] = useState(() => scrollMemoryPx.get(bangumiId) ?? 0);
  const onScrollChange = useCallback((px: number) => { scrollMemoryPx.set(bangumiId, px); }, [bangumiId]);
  return { initialScrollTopPx, onScrollChange };
}

function useChatHandoff(): (selection: PointSelection) => void {
  const navigate = useNavigate();
  return (selection) => {
    void navigate({ to: "/chat", search: handoffSearchOf(selection) });
  };
}

function selectionProps(rows: ReturnType<typeof projectDirectoryRows>, rawSelection: readonly string[], setSelection: (ids: readonly string[]) => void, onStartItinerary: (selection: PointSelection) => void) {
  return { selectedPointIds: pruneSelection(rawSelection, rows), onSelectionChange: setSelection, onStartItinerary };
}

function detailViewProps(bangumiId: string, locale: DirectoryLocale, hueFor: HueDerivation, overview: ReturnType<typeof useBangumiDirectory>, rawSelection: readonly string[], setSelection: (ids: readonly string[]) => void, onStartItinerary: (selection: PointSelection) => void, scroll: ReturnType<typeof useScrollMemory>) {
  const rows = projectDirectoryRows(overview);
  const work = { workTitle: overview.title, workTitleCn: overview.title_cn, locale, regionCount: overview.circles.length };
  const identity = { bangumiId, hueDegrees: hueFor(bangumiId), rows, copy: directoryCopyFor(locale), dataState: "ready" as const, ...work };
  return { ...identity, ...selectionProps(rows, rawSelection, setSelection, onStartItinerary), ...scroll };
}

/* The directory speaks the language in force — the provider the route pins,
 * never a loader-time default, so a zh or en browser reads zh or en chrome. */
function useSelectionState(selection: readonly string[] | undefined, onSelectionChange: ((ids: readonly string[]) => void) | undefined) {
  const [innerSelection, setInnerSelection] = useState<readonly string[]>([]);
  const controlled = selection !== undefined && onSelectionChange !== undefined;
  return { rawSelection: controlled ? selection : innerSelection, setSelection: controlled ? onSelectionChange : setInnerSelection };
}

export function BangumiDetailPage({ bangumiId, hueFor, selection, onSelectionChange }: BangumiDetailPageProps) {
  const locale = useLocale();
  const overview = useBangumiDirectory(bangumiId);
  const { rawSelection, setSelection } = useSelectionState(selection, onSelectionChange);
  const onStartItinerary = useChatHandoff();
  const scroll = useScrollMemory(bangumiId);
  return <BangumiDetailView {...detailViewProps(bangumiId, locale, hueFor, overview, rawSelection, setSelection, onStartItinerary, scroll)} />;
}
