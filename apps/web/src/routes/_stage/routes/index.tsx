import { createFileRoute } from "@tanstack/react-router";
import { SavedRouteLibraryHost } from "../../../components/stage-shell/SavedRouteLibraryHost";
import { LocaleProvider } from "../../../i18n/LocaleProvider";

export const Route = createFileRoute("/_stage/routes/")({ component: RoutesIndexRoute });

/** The `/routes` SavedRoute library: the composition layer owns the
 * `useMyRoutes` read and auth posture; the view itself is pure props. */
function RoutesIndexRoute() {
  return (
    <LocaleProvider>
      <SavedRouteLibraryHost />
    </LocaleProvider>
  );
}
