import type { PopularBangumi } from "@animichi/contract";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { usePopularRanking } from "../../api/hooks/use-popular";
import type { Dict } from "../../i18n/dictionaries";
import { useDict, useLocale } from "../../i18n/LocaleProvider";
import type { Locale } from "../../i18n/locales";
import { Skeleton } from "../../lib/Skeleton";

const RANK_BADGES = ["bg-gold text-gold-ink", "bg-primary text-primary-ink", "bg-nook-pink text-nook-ink"] as const;
const PLACEHOLDER_ROWS = 3;

function rowTitle(row: PopularBangumi, locale: Locale): string {
  return locale === "zh" ? (row.title_cn ?? row.title) : row.title;
}

function RankBadge({ rank }: Readonly<{ rank: number }>) {
  return <span aria-hidden="true" className={`home-rank-badge ${RANK_BADGES[rank - 1] ?? "bg-muted text-fg-ink"}`}>{rank}</span>;
}

function RankItem({ row, rank, locale, home }: Readonly<{ row: PopularBangumi; rank: number; locale: Locale; home: Dict["home"] }>) {
  return <li><Link className="home-paper home-focus home-rank-link" to="/anime/$bangumiId" params={{ bangumiId: row.bangumi_id }}><RankBadge rank={rank} /><span className="min-w-0 flex-1 truncate font-bold text-fg">{rowTitle(row, locale)}</span><span className="home-spot-pill">{row.points_count} {home.popular_spots}</span></Link></li>;
}

function RankList({ rows, home }: Readonly<{ rows: readonly PopularBangumi[]; home: Dict["home"] }>) {
  const locale = useLocale();
  return <ol className="m-0 grid list-none gap-2.5 p-0">{rows.map((row, index) => <RankItem key={row.bangumi_id} row={row} rank={index + 1} locale={locale} home={home} />)}</ol>;
}

function RankingSection({ home, children }: Readonly<{ home: Dict["home"]; children: ReactNode }>) {
  return <section aria-labelledby="popular-title" className="home-card"><h2 className="m-0 text-lg font-extrabold text-fg" id="popular-title">{home.popular_title}</h2>{children}</section>;
}

function RankingSkeletonRow() {
  return <li aria-hidden="true" className="home-paper home-rank-link"><Skeleton className="size-8 shrink-0 rounded-full" /><Skeleton className="h-5 flex-1 rounded-md" /><Skeleton className="h-6 w-20 shrink-0 rounded-full" /></li>;
}

function RankingLoading({ home }: Readonly<{ home: Dict["home"] }>) {
  return <div role="status"><span className="sr-only">{home.popular_title}…</span><ul aria-hidden="true" className="m-0 grid list-none gap-2.5 p-0">{Array.from({ length: PLACEHOLDER_ROWS }, (_unused, index) => <RankingSkeletonRow key={index} />)}</ul></div>;
}

function RankingContent({ rows, home }: Readonly<{ rows: readonly PopularBangumi[]; home: Dict["home"] }>) {
  if (rows.length === 0) return <p className="home-paper m-0 px-4 py-4 text-muted-fg">{home.popular_empty}</p>;
  return <RankList home={home} rows={rows} />;
}

/** "人気ランキング": popular titles from the existing catalog endpoint; an empty
 * or failed query degrades to a graceful empty state (spec S5.5). */
export function PopularRanking() {
  const home = useDict().home;
  const query = usePopularRanking();
  if (query.isPending) return <RankingSection home={home}><RankingLoading home={home} /></RankingSection>;
  const rows = query.isSuccess ? query.data.bangumi : [];
  return <RankingSection home={home}><RankingContent home={home} rows={rows} /></RankingSection>;
}
