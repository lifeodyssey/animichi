import { Link } from "@tanstack/react-router";
import { useDict } from "../../../i18n/LocaleProvider";

/* Flat v4 secondary pill: quiet paper outline — the solid vermilion accent
 * belongs to the search submit alone, so this entry reads as the calm
 * always-on path into chat. `whitespace-nowrap` so it never folds at 320px. */
const CTA = "ui-tap v4-focus-ring inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-full border border-hairline bg-surface px-5 text-body font-medium text-ink no-underline transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none hover:bg-surface-subtle active:bg-surface-subtle";

/** 「新しい巡礼」: the home's always-present way into chat, a quiet paper
 * outline so the page's single solid accent stays the search submit. No
 * route selected, so chat starts a fresh conversation — the entry a home
 * page without routes still needs. The plus is decoration: the link's name
 * is the dictionary's. */
export function NewPilgrimageEntry() {
  const home = useDict().home;
  return (
    <span>
      <Link className={CTA} to="/chat"><span aria-hidden="true" className="mr-1">＋</span>{home.new_pilgrimage}</Link>
    </span>
  );
}
