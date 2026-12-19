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

function SettingsLink({ label }: Readonly<{ label: string }>) {
  return (
    <Link to="/settings" className="animal-btn animal-btn-default animal-btn-middle home-focus home-settings" aria-label={label} title={label}>
      <svg aria-hidden="true" className="size-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h9m4 0h3M4 17h3m4 0h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></svg>
      <span className="[display:none] sm:[display:inline]">{label}</span>
    </Link>
  );
}

function HeaderActions({ dict }: Readonly<{ dict: Dict }>) {
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <span className="home-pill"><span aria-hidden="true" className="size-2.5 rounded-full bg-success-fg" />{dict.home.signed_in}</span>
      <LocaleSwitcher />
      <SettingsLink label={dict.settings.title} />
    </div>
  );
}

function AppHomeHeader({ dict }: Readonly<{ dict: Dict }>) {
  return (
    <header className="flex w-full flex-wrap items-center justify-between gap-3 py-5">
      <BrandLockup landing={dict.landing} />
      <HeaderActions dict={dict} />
    </header>
  );
}

function chipColor(index: number): string {
  const slot = index % 3;
  if (slot === 0) return "bg-nook-yellow";
  return slot === 1 ? "bg-nook-teal" : "bg-nook-pink";
}

function QuickExamples({ examples, label, onSelect }: Readonly<{ examples: readonly string[]; label: string; onSelect: (query: string) => void }>) {
  return (
    <div className="flex flex-wrap items-center gap-2.5" role="group" aria-label={label}>
      {examples.map((query, i) => <button key={query} type="button" onClick={() => { onSelect(query); }} className={`home-chip px-4 py-2 text-sm ${chipColor(i)}`}>{query}</button>)}
    </div>
  );
}

function SearchCard({ dict, onSearch }: Readonly<{ dict: Dict; onSearch: (query: string) => void }>) {
  return (
    <section aria-labelledby="home-search-title" className="home-card gap-4 shadow-[var(--shadow-press-lg)] sm:p-6">
      <h1 id="home-search-title" className="m-0 font-body text-2xl font-black leading-tight text-fg sm:text-3xl">{dict.home.search_title}</h1>
      <SearchBox onSubmit={onSearch} />
      <QuickExamples examples={dict.landing.examples} label={dict.home.examples_label} onSelect={onSearch} />
    </section>
  );
}

/** Authenticated App Home: Animal Island top bar + search card + マイ巡礼 +
 * 人気ランキング (spec S5.5). */
export function AppHome({ onSearch }: AppHomeProps) {
  const dict = useDict();
  return (
    <main className="home-ground px-4 pb-12 sm:px-6">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6"><AppHomeHeader dict={dict} /><SearchCard dict={dict} onSearch={onSearch} /><MyRoutes /><PopularRanking /></div>
    </main>
  );
}
