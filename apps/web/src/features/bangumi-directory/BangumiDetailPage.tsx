/**
 * `BangumiDetailPage` — the composition wrapper of `/anime/$bangumiId`. It
 * owns the directory read, the controlled selection state and the handoff
 * navigation into `/chat`; the view underneath stays pure-props. The scroll
 * restoration of the inner list is the router's own contract
 * (`data-scroll-restoration-id`), so no position is copied into local state.
 */

import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useBangumiDirectory } from "../../api/hooks/use-bangumi-directory";
import { BangumiDetailView } from "./BangumiDetailView";
import { directoryCopyFor } from "./copy";
import { handoffSearchOf } from "./lib/handoff";
import { pruneSelection } from "./lib/selection";
import { projectDirectoryRows, type HueDerivation } from "./lib/projection";
import type { DirectoryLocale, PointSelection } from "./lib/types";

export type BangumiDetailPageProps = Readonly<{
  bangumiId: string;
  locale: DirectoryLocale;
  /** The one canonical hue derivation, supplied by the route composition. */
  hueFor: HueDerivation;
}>;

function useChatHandoff(): (selection: PointSelection) => void {
  const navigate = useNavigate();
  return (selection) => {
    void navigate({ to: "/chat", search: handoffSearchOf(selection) });
  };
}

function selectionProps(rows: ReturnType<typeof projectDirectoryRows>, rawSelection: readonly string[], setSelection: (ids: readonly string[]) => void, onStartItinerary: (selection: PointSelection) => void) {
  return { selectedPointIds: pruneSelection(rawSelection, rows), onSelectionChange: setSelection, onStartItinerary };
}

function detailViewProps(bangumiId: string, locale: DirectoryLocale, hueFor: HueDerivation, rows: ReturnType<typeof projectDirectoryRows>, rawSelection: readonly string[], setSelection: (ids: readonly string[]) => void, onStartItinerary: (selection: PointSelection) => void) {
  const identity = { bangumiId, hueDegrees: hueFor(bangumiId), rows, copy: directoryCopyFor(locale), dataState: "ready" as const };
  return { ...identity, ...selectionProps(rows, rawSelection, setSelection, onStartItinerary) };
}

export function BangumiDetailPage({ bangumiId, locale, hueFor }: BangumiDetailPageProps) {
  const overview = useBangumiDirectory(bangumiId);
  const rows = useMemo(() => projectDirectoryRows(overview), [overview]);
  const [rawSelection, setSelection] = useState<readonly string[]>([]);
  const onStartItinerary = useChatHandoff();
  return <BangumiDetailView {...detailViewProps(bangumiId, locale, hueFor, rows, rawSelection, setSelection, onStartItinerary)} />;
}
