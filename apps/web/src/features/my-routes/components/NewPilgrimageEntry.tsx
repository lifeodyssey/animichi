import { Link } from "@tanstack/react-router";
import { useDict } from "../../../i18n/LocaleProvider";

/* Flat v4 primary pill: solid inari ground, zero offset shadow, 44px floor,
 * `whitespace-nowrap` so it never folds at 320px (V1). */
const CTA = "ui-tap v4-focus-ring inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-full bg-inari px-5 text-body font-medium text-on-inari no-underline transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none hover:bg-inari-pressed active:bg-inari-pressed";

/** 「新しい巡礼」: the home's always-present way into chat, inari so it stays the
 * page's main call to action wherever the caller places it. No route selected,
 * so chat starts a fresh conversation — the entry a home page without routes
 * still needs. The plus is decoration: the link's name is the dictionary's. */
export function NewPilgrimageEntry() {
  const home = useDict().home;
  return (
    <span>
      <Link className={CTA} to="/chat"><span aria-hidden="true" className="mr-1">＋</span>{home.new_pilgrimage}</Link>
    </span>
  );
}
