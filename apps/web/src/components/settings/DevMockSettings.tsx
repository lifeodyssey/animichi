import type { AuthStatus } from "../../lib/auth/session";
import { ThemeSwitch } from "./ThemeSwitch";

/** Dev-only theme and mock-account controls, rendered only under dev:mock. */
function MockIntro({ mode }: Readonly<{ mode: string }>) {
  return (
    <div className="settings-section__intro">
      <h2 id="settings-dev-mock-heading">Dev mock mode</h2>
      <p>Offline browser mock controls. Current mock account: {mode}.</p>
    </div>
  );
}

function MockAuthCopy() {
  return (
    <span className="settings-control-copy">
      <strong>Mock account</strong>
      <span>Switch the fake signed-in state for offline journeys.</span>
    </span>
  );
}

function MockAuthLinks() {
  return (
    <div className="settings-control-row">
      <MockAuthCopy />
      <nav aria-label="Mock auth state" className="flex gap-3">
        <a href="/settings?mockAuth=signed-in">Signed in</a><a href="/settings?mockAuth=signed-out">Signed out</a>
      </nav>
    </div>
  );
}

export function DevMockSettings({ auth }: Readonly<{ auth: AuthStatus }>) {
  const mode = auth === "authenticated" ? "signed-in" : "signed-out";
  return (
    <section id="dev-mock" className="settings-section" aria-labelledby="settings-dev-mock-heading">
      <MockIntro mode={mode} />
      <ThemeSwitch />
      <MockAuthLinks />
    </section>
  );
}
