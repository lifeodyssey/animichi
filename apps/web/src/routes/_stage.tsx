import { Outlet, createFileRoute } from "@tanstack/react-router";
import { StageShellHost } from "../components/stage-shell/StageShellHost";
import { LocaleProvider } from "../i18n/LocaleProvider";

export const Route = createFileRoute("/_stage")({ component: StageLayout });

/** Pathless persistent layout: one `StageShellHost` (responsive shell,
 * in-place settings dialog, persistent map-canvas slot) wraps every child
 * route without unmounting across workbench navigation. */
function StageLayout() {
  return (
    <LocaleProvider>
      <StageShellHost>
        <Outlet />
      </StageShellHost>
    </LocaleProvider>
  );
}
