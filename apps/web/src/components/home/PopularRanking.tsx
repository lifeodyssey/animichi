import type { PopularBangumi } from "@animichi/contract";
import { Link } from "@tanstack/react-router";
import { usePopularRanking } from "../../api/hooks/use-popular";
import type { Dict } from "../../i18n/dictionaries";
import { useDict, useLocale } from "../../i18n/LocaleProvider";
import type { Locale } from "../../i18n/locales";
import { Skeleton } from "../../lib/Skeleton";

const PLACEHOLDER_ROWS = 3;
const LINK_CLASS = "home-rank-link home-focus";

function rowTitle(row: PopularBangumi, locale: Locale): string {
  return locale === "zh" ? (row.title_cn ?? row.title) : row.title;
}

function RankItem({ row, rank, locale, home }: Readonly<{ row: PopularBangumi; rank: number; locale: Locale; home: Dict["home"] }>) {
  return (
    <li><Link className={LINK_CLASS} to="/anime/$bangumiId" params={{ bangumiId: row.bangumi_id }}>
      <span aria-hidden="true" className="w-5 shrink-0 text-center text-sm font-bold text-muted-fg">{rank}</span>
      <span className="min-w-0 flex-1 truncate font-bold text-fg">{rowTitle(row, locale)}</span>
      <span className="shrink-0 text-sm text-muted-fg">{row.points_count} {home.popular_spots}</span><span aria-hidden="true" className="shrink-0 text-muted-fg">›</span>
    </Link></li>
  );
}

function RankList({ rows, home }: Readonly<{ rows: readonly PopularBangumi[]; home: Dict["home"] }>) {
  const locale = useLocale();
  return <ol className="m-0 list-none p-0">{rows.map((row, index) => <RankItem key={row.bangumi_id} row={row} rank={index + 1} locale={locale} home={home} />)}</ol>;
}

function RankingHeading({ home }: Readonly<{ home: Dict["home"] }>) {
  return <h2 className="m-0 text-lg font-bold text-fg" id="popular-title">{home.popular_title}</h2>;
}

function RankingSkeletonRow() {
  return <li aria-hidden="true" className="flex min-h-[44px] items-center gap-3 px-3 py-2"><Skeleton className="h-4 w-5 shrink-0 rounded" /><Skeleton className="h-5 flex-1 rounded-md" /><Skeleton className="h-4 w-16 shrink-0 rounded" /></li>;
}

function RankingLoading({ home }: Readonly<{ home: Dict["home"] }>) {
  return (
    <section aria-labelledby="popular-title" className="grid gap-2 rounded-2xl bg-card p-4">
      <RankingHeading home={home} />
      <div role="status"><span className="sr-only">{home.popular_title}…</span><ul aria-hidden="true" className="m-0 list-none p-0">{Array.from({ length: PLACEHOLDER_ROWS }, (_unused, index) => <RankingSkeletonRow key={index} />)}</ul></div>
    </section>
  );
}

/** No titles is not a failure: the heading and its line stand on the page's own
 * ground instead of a card that reads like content that failed to load. */
function EmptyRanking({ home }: Readonly<{ home: Dict["home"] }>) {
  return (
    <section aria-labelledby="popular-title" className="grid gap-2">
      <RankingHeading home={home} />
      <p className="m-0 text-muted-fg">{home.popular_empty}</p>
    </section>
  );
}

function RankedTitles({ rows, home }: Readonly<{ rows: readonly PopularBangumi[]; home: Dict["home"] }>) {
  return (
    <section aria-labelledby="popular-title" className="grid gap-2 rounded-2xl bg-card p-4">
      <RankingHeading home={home} />
      <RankList rows={rows} home={home} />
    </section>
  );
}

/** "人気ランキング": popular titles from the existing catalog endpoint; an empty
 * or failed query degrades to a graceful empty state (spec S5.5). */
export function PopularRanking() {
  const home = useDict().home;
  const query = usePopularRanking();
  if (query.isPending) return <RankingLoading home={home} />;
  const rows = query.isSuccess ? query.data.bangumi : [];
  return rows.length === 0 ? <EmptyRanking home={home} /> : <RankedTitles home={home} rows={rows} />;
}
