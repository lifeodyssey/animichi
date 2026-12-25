/**
 * Pure view-model types of the Bangumi directory deep module (FE-T3D).
 * ADR-0002 vocabulary throughout: Point, Bangumi, Itinerary, SavedRoute.
 * Everything here is immutable data or a callback shape — no network, no
 * storage, no transport imports. The wire projections that fill these shapes
 * live in the composing hooks and route wrappers, never in the visual layer.
 */

/** The module's locale set mirrors the app's `i18n/locales` triple. */
export type DirectoryLocale = "ja" | "zh" | "en";

/** One row of the `/anime` Bangumi catalog: what a visitor scans a work by. */
export interface BangumiCatalogEntry {
  readonly bangumiId: string;
  /** The Japanese work title — a proper noun, always rendered `lang="ja"`. */
  readonly title: string;
  /** The localized title when the catalog knows one (zh today). */
  readonly localizedTitle: string | undefined;
  readonly city: string | undefined;
  readonly pointsCount: number;
  /** Cover artwork the catalog carries, when present. */
  readonly coverUrl?: string | undefined;
  /** Deterministic hue (degrees) from `bangumiHueFor` — data, not a token. */
  readonly hueDegrees: number;
}

/** One row of the `/anime/$bangumiId` Point directory. */
export interface DirectoryPointRow {
  readonly pointId: string;
  readonly name: string;
  readonly episode: number | undefined;
  readonly timeSeconds: number | undefined;
  readonly city: string | undefined;
  readonly latitude: number;
  readonly longitude: number;
  /** Representative anime still for the directory thumb, when present. */
  readonly screenshotUrl?: string | undefined;
}

/** The multi-select handoff payload: the visitor's chosen Points of one Bangumi. */
export interface PointSelection {
  readonly bangumiId: string;
  /** Selected Point ids in selection order — never sorted into scene order,
   * because the handoff communicates what the visitor picked, in the order
   * they picked it. */
  readonly pointIds: readonly string[];
}

/** What `/anime/$bangumiId` renders: the work header, its directory rows and
 * the live selection state, all immutable. */
export interface BangumiDetailViewData {
  readonly bangumiId: string;
  readonly hueDegrees: number;
  readonly rows: readonly DirectoryPointRow[];
  readonly selectedPointIds: readonly string[];
}

/** One leg of a SavedRoute, per the v2 contract law: transit minutes and
 * walk minutes are separate facts that are never summed into one number. */
export interface TimetableLeg {
  readonly legIndex: number;
  readonly transitMinutes: number;
  readonly walkMinutes: number;
}

/** One stop of the SavedRoute timetable. */
export interface TimetableStop {
  readonly stopIndex: number;
  readonly clusterId: string;
  readonly name: string;
  /** Bangumi titles this stop belongs to — full names, never truncated. */
  readonly bangumiTitles: readonly string[];
  /** Minutes spent at the stop itself. */
  readonly dwellMinutes: number;
  /** The stop's clock window when the planner timed it ("09:25" arrive,
   * "09:45" depart) — absent for untimed projections. */
  readonly arrive?: string;
  readonly depart?: string;
  /** The travel leg that leads INTO this stop; absent on the first stop. */
  readonly inboundLeg: TimetableLeg | undefined;
  /** Episode the stop appears in, when the point carries one. */
  readonly episode?: number | undefined;
  /** Representative anime still for the share card / thumb. */
  readonly screenshotUrl?: string | undefined;
  /** Whether a field-walk check-in already stamped this stop. */
  readonly visited?: boolean | undefined;
}

/** The `/routes/$savedRouteId` timetable view model. */
export interface SavedRouteTimetableData {
  readonly routeId: string;
  readonly title: string;
  readonly bangumiTitles: readonly string[];
  readonly stops: readonly TimetableStop[];
  readonly totalTransitMinutes: number;
  readonly totalWalkMinutes: number;
  readonly totalDwellMinutes: number;
  /** The saving lifecycle, when known (drives the per-stop status labels). */
  readonly status?: "draft" | "saved" | "completed" | undefined;
  /** Primary Bangumi id — the route container's dynamic theme key. */
  readonly bangumiId?: string | undefined;
  /** Hero photo for the 9:16 share card preview. */
  readonly coverPhotoUrl?: string | undefined;
}

/** The localized chrome of one directory surface, assembled once in `copy.ts`
 * so stories and production never hand-assemble label fragments. */
export interface DirectoryCopy {
  readonly searchPlaceholder: string;
  readonly searchLabel: string;
  readonly pointsCountLabel: (count: number) => string;
  /** The region count in the detail page's subtitle ("3 地域" / "3 个地区" / "3 regions"). */
  readonly regionsCountLabel: (count: number) => string;
  readonly regionUnknownLabel: string;
  readonly emptyCatalogTitle: string;
  readonly emptyCatalogHint: string;
  readonly emptyFilterTitle: string;
  readonly emptyFilterHint: string;
  readonly loadingLabel: string;
  readonly errorTitle: string;
  readonly errorHint: string;
  readonly retryLabel: string;
  readonly directoryHeading: string;
  readonly episodeLabel: (episode: number) => string;
  readonly selectedCountLabel: (count: number, maximum: number) => string;
  readonly clearSelectionLabel: string;
  readonly startItineraryLabel: string;
  readonly selectionFullHint: string;
  readonly noPointsTitle: string;
  readonly noPointsHint: string;
  readonly timetableHeading: string;
  readonly stopsCountLabel: (count: number) => string;
  readonly transitUnit: string;
  readonly walkUnit: string;
  readonly minutesUnit: string;
  readonly dwellLabel: string;
  readonly totalLabel: string;
  readonly openWalkLabel: string;
  readonly walkNowLabel: string;
  readonly catalogTitle: string;
  readonly catalogSubtitle: string;
  readonly allRegionsLabel: string;
  readonly clearFiltersLabel: string;
  readonly regionFilterLabel: string;
  readonly statusVisited: string;
  readonly statusNext: string;
  readonly statusPlanned: string;
  readonly exportShareLabel: string;
  readonly exportShortLabel: string;
  readonly exportingShareLabel: string;
  readonly exportedShareLabel: string;
  readonly shareCardHanko: string;
  readonly mapStripLabel: string;
  readonly sharePreviewLabel: string;
  readonly signInTitle: string;
  readonly signInBody: string;
  readonly signInCta: string;
  /** Accessible label of the share-preview modal's close control. */
  readonly dialogCloseLabel: string;
}
