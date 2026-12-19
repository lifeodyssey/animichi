import { Link } from "@tanstack/react-router";
import { useDict } from "../../../i18n/LocaleProvider";

/** The library's own pill and its 3D press; nothing here re-states a colour or
 * a radius the design tokens already carry. */
const CTA = "animal-btn animal-btn-primary animal-btn-middle home-focus min-h-[44px] no-underline";

/** The gold ground rides the wrapper, the way `DoorwaySummary.tsx` retints the
 * library's own pill: only the two custom properties change, never the press. */
const GOLD = "[--animal-bg-color:var(--color-gold)] [--animal-text-color:var(--color-gold-ink)]";

/** 「新しい巡礼」: the home's always-present way into chat, gold so it stays the
 * page's main call to action wherever the caller places it. No route selected,
 * so chat starts a fresh conversation — the entry a home page without routes
 * still needs. The plus is decoration: the link's name is the dictionary's. */
export function NewPilgrimageEntry() {
  const home = useDict().home;
  return (
    <span className={GOLD}>
      <Link className={CTA} to="/chat"><span aria-hidden="true" className="mr-1">＋</span>{home.new_pilgrimage}</Link>
    </span>
  );
}
