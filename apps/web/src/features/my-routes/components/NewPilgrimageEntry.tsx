import { Link } from "@tanstack/react-router";
import { useDict } from "../../../i18n/LocaleProvider";

/* The page's pill in local classes over the `--color-*` ramp — the retired
 * package's class layer is gone; the press shadow and 44px floor are the same
 * measurements the rest of the page presses with. */
const CTA = "inline-flex min-h-[44px] items-center justify-center rounded-full border-2 px-5 py-2 text-base font-bold no-underline shadow-[var(--shadow-press)] transition-transform duration-100 [line-height:1.35] hover:-translate-y-0.5 active:translate-y-1 active:shadow-none motion-reduce:transition-none motion-reduce:transform-none";

/** The inari ground: the page's main call to action wherever the caller places
 * the entry (v4 token law — the retired gold ramp is gone). */
const INARI = "border-inari bg-inari text-on-inari";

/** 「新しい巡礼」: the home's always-present way into chat, inari so it stays the
 * page's main call to action wherever the caller places it. No route selected,
 * so chat starts a fresh conversation — the entry a home page without routes
 * still needs. The plus is decoration: the link's name is the dictionary's. */
export function NewPilgrimageEntry() {
  const home = useDict().home;
  return (
    <span>
      <Link className={`${CTA} ${INARI}`} to="/chat"><span aria-hidden="true" className="mr-1">＋</span>{home.new_pilgrimage}</Link>
    </span>
  );
}
