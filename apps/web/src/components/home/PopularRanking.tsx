import type { PopularBangumi } from "@animichi/contract";
import { Link } from "@tanstack/react-router";
import { usePopularRanking } from "../../api/hooks/use-popular";
import type { Dict } from "../../i18n/dictionaries";
import { useDict, useLocale } from "../../i18n/LocaleProvider";
import type { Locale } from "../../i18n/locales";

function rowTitle(row: PopularBangumi, locale: Locale): string {
  return locale === "zh" ? (row.title_cn ?? row.title) : row.title;
}

function RankItem({ row, locale, home }: { readonly row: PopularBangumi; readonly locale: Locale; readonly home: Dict["home"] }) {
  return (
    <li>
      <Link className="ui-tap v4-focus-ring flex min-h-11 items-center gap-3 rounded-xl px-3 text-body hover:bg-surface-subtle active:bg-surface-subtle" to="/anime/$bangumiId" params={{ bangumiId: row.bangumi_id }}>
        <span className="min-w-0 truncate font-semibold text-ink">{rowTitle(row, locale)}</span>
        <span className="ml-auto shrink-0 text-caption tabular-nums text-ink-secondary">{row.points_count} {home.popular_spots}</span>
      </Link>
    </li>
  );
}

function RankList({ rows, home }: { readonly rows: readonly PopularBangumi[]; readonly home: Dict["home"] }) {
  const locale = useLocale();
  return (
    <ol className="m-0 list-none p-0">
      {rows.map((row) => <RankItem key={row.bangumi_id} row={row} locale={locale} home={home} />)}
    </ol>
  );
}

function RankingHeading({ home }: { readonly home: Dict["home"] }) {
  return <h2 className="m-0 text-lg font-bold text-ink" id="popular-title">{home.popular_title}</h2>;
}

/** No titles is not a failure: the heading and its line stand on the page's own
 * ground instead of a card that reads like content that failed to load. */
function EmptyRanking({ home }: { readonly home: Dict["home"] }) {
  return (
    <section aria-labelledby="popular-title" className="grid gap-2">
      <RankingHeading home={home} />
      <p className="m-0 text-ink-secondary">{home.popular_empty}</p>
    </section>
  );
}

function RankedTitles({ rows, home }: { readonly rows: readonly PopularBangumi[]; readonly home: Dict["home"] }) {
  return (
    <section aria-labelledby="popular-title" className="grid gap-2 rounded-2xl border border-hairline bg-surface p-4">
      <RankingHeading home={home} />
      <RankList rows={rows} home={home} />
    </section>
  );
}

/** "人気ランキング": popular titles from the existing agent endpoint; an empty
 * or failed query degrades to a graceful empty state (spec S5.5). */
export function PopularRanking() {
  const home = useDict().home;
  const query = usePopularRanking();
  if (query.isPending) return <p role="status" className="text-ink-secondary">{home.popular_title}…</p>;
  const rows = query.isSuccess ? query.data.bangumi : [];
  return rows.length === 0 ? <EmptyRanking home={home} /> : <RankedTitles home={home} rows={rows} />;
}
