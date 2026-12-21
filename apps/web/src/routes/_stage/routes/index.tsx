import { createFileRoute } from "@tanstack/react-router";
import { SavedRouteLibraryHost } from "../../../components/stage-shell/SavedRouteLibraryHost";

export const Route = createFileRoute("/_stage/routes/")({ component: RoutesIndexRoute });

/** The `/routes` SavedRoute library: the composition layer owns the
 * `useMyRoutes` read and auth posture; the view itself is pure props. The
 * locale comes from `_stage.tsx`'s single `LocaleProvider` — a nested one
 * here would freeze the page in the mount-time locale while the in-place
 * settings dialog switches the shell around it. */
function RoutesIndexRoute() {
  return <SavedRouteLibraryHost />;
}
