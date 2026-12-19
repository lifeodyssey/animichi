import { Link } from "@tanstack/react-router";
import { MyRoutes } from "../../features/my-routes/components/MyRoutes";
import type { Dict } from "../../i18n/dictionaries";
import { useDict } from "../../i18n/LocaleProvider";
import { LocaleSwitcher } from "../../i18n/LocaleSwitcher";
import { BrandLockup } from "../../lib/BrandLockup";
import { PopularRanking } from "./PopularRanking";
import { SearchBox } from "./SearchBox";

interface AppHomeProps {
  readonly onSearch: (query: string) => void;
}

const SETTINGS_LINK = "home-focus inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full border border-border bg-card px-3 text-sm font-bold text-fg no-underline hover:bg-muted";

function SettingsLink({ label }: Readonly<{ label: string }>) {
  return (
    <Link to="/settings" className={SETTINGS_LINK} aria-label={label} title={label}>
      <svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h9m4 0h3M4 17h3m4 0h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></svg>
      <span className="[display:none] sm:[display:inline]">{label}</span>
    </Link>
  );
}

function SignedInBadge({ label }: Readonly<{ label: string }>) {
  return (
    <span className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-soft bg-card px-3 text-xs font-bold text-fg">
      <span aria-hidden="true" className="size-2 rounded-full bg-success-fg" />
      {label}
    </span>
  );
}

function AppHomeHeader({ dict }: Readonly<{ dict: Dict }>) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <BrandLockup landing={dict.landing} tone="surface" />
      <div className="flex flex-wrap items-center gap-2"><SignedInBadge label={dict.home.signed_in} /><LocaleSwitcher /><SettingsLink label={dict.settings.title} /></div>
    </header>
  );
}

/** Authenticated App Home: lightweight top bar + search + マイ巡礼 (whose title
 * row carries 新しい巡礼) + 人気ランキング (spec S5.5). The chat entry is not
 * conditional: a caller with no route yet needs it most, so it rides the
 * my-routes block's own frame. */
export function AppHome({ onSearch }: AppHomeProps) {
  const dict = useDict();
  return (
    <main className="mx-auto grid max-w-2xl gap-6 px-4 py-8">
      <AppHomeHeader dict={dict} /><SearchBox onSubmit={onSearch} /><MyRoutes /><PopularRanking />
    </main>
  );
}
