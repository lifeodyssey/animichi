/**
 * `StageShellChrome` — the shell-chrome contract between the persistent
 * `_stage` layout and the routes inside it. The layout owns two pieces of
 * chrome state; a child route only ever REQUESTS a posture:
 *
 * - `railCollapsed`: the desktop sidebar folds from the 232px progressive
 *   sidebar to the 52px icon rail. A route earns it by path (`/routes/$id`,
 *   the timetable canvas) or by request (`/chat` once its draft has spots);
 *   the visitor's own toggle overrides that default until the default itself
 *   changes, so an auto-collapse is never fought by a stale manual choice.
 * - `hideMobileCapsule`: a route that owns the whole phone screen asks the
 *   192×46px capsule to step aside.
 *
 * Outside a provider the request hook is a no-op and the read hook answers
 * the detached posture, so a surface rendered alone (a story, a unit test)
 * never needs the shell around it.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

export interface StageShellChromeRequest {
  readonly railCollapsed?: boolean;
  readonly hideMobileCapsule?: boolean;
}

export interface StageShellChrome {
  readonly railCollapsed: boolean;
  readonly hideMobileCapsule: boolean;
  readonly toggleRail: () => void;
}

function detachedToggle(): void {
  return undefined;
}

const DETACHED: StageShellChrome = { railCollapsed: false, hideMobileCapsule: false, toggleRail: detachedToggle };
const ChromeContext = createContext<StageShellChrome>(DETACHED);
const RequestContext = createContext<(request: StageShellChromeRequest) => void>(detachedToggle);

/** Routes whose canvas earns the 52px rail by default: the saved-route
 * timetable at `/routes/{id}` (never the `/routes` library itself). */
const RAIL_BY_DEFAULT_PATH = /^\/routes\/[^/]+/u;

/** Routes that own the whole phone screen: the field walk at `/walk/{id}`
 * and the saved-route timetable at `/routes/{id}` — both are single-focus
 * canvases where the floating capsule only ever covers content. */
const CAPSULE_HIDDEN_PATH = /^\/(walk|routes)\/[^/]+/u;

export function railDefaultFor(pathname: string, request: StageShellChromeRequest): boolean {
  return request.railCollapsed === true || RAIL_BY_DEFAULT_PATH.test(pathname);
}

export function capsuleHiddenFor(pathname: string, request: StageShellChromeRequest): boolean {
  return request.hideMobileCapsule === true || CAPSULE_HIDDEN_PATH.test(pathname);
}

interface RailOverride {
  readonly whenDefault: boolean;
  readonly collapsed: boolean;
}

/** The visitor's toggle, keyed to the default it overrode: once the route
 * default flips, the stale override stops applying on its own. */
function useRail(byDefault: boolean): Pick<StageShellChrome, "railCollapsed" | "toggleRail"> {
  const [override, setOverride] = useState<RailOverride | null>(null);
  const railCollapsed = override?.whenDefault === byDefault ? override.collapsed : byDefault;
  const toggleRail = useCallback(() => { setOverride({ whenDefault: byDefault, collapsed: !railCollapsed }); }, [byDefault, railCollapsed]);
  return { railCollapsed, toggleRail };
}

function useChromeValue(pathname: string, request: StageShellChromeRequest): StageShellChrome {
  const { railCollapsed, toggleRail } = useRail(railDefaultFor(pathname, request));
  const hideMobileCapsule = capsuleHiddenFor(pathname, request);
  return useMemo(() => ({ railCollapsed, hideMobileCapsule, toggleRail }), [railCollapsed, hideMobileCapsule, toggleRail]);
}

export function StageShellChromeProvider({ pathname, children }: Readonly<{ pathname: string; children: ReactNode }>) {
  const [request, setRequest] = useState<StageShellChromeRequest>({});
  const value = useChromeValue(pathname, request);
  return <RequestContext.Provider value={setRequest}><ChromeContext.Provider value={value}>{children}</ChromeContext.Provider></RequestContext.Provider>;
}

/** The chrome posture in force. */
export function useStageShellChrome(): StageShellChrome {
  return useContext(ChromeContext);
}

/** A child route's chrome request, withdrawn when the route unmounts. */
export function useStageShellChromeRequest({ railCollapsed, hideMobileCapsule }: StageShellChromeRequest): void {
  const setRequest = useContext(RequestContext);
  useEffect(() => {
    setRequest({ railCollapsed, hideMobileCapsule });
    return () => { setRequest({}); };
  }, [setRequest, railCollapsed, hideMobileCapsule]);
}
