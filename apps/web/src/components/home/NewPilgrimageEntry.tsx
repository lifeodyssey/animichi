import { Link } from "@tanstack/react-router";
import { useDict } from "../../i18n/LocaleProvider";

/** The library's own pill and its 3D press; nothing here re-states a colour or
 * a radius the design tokens already carry. */
const CTA = "animal-btn animal-btn-primary animal-btn-middle no-underline";

/** 「新しい巡礼」: the home's always-present way into chat. No route selected, so
 * chat starts a fresh conversation — the entry a home page without routes
 * still needs. */
export function NewPilgrimageEntry() {
  const home = useDict().home;
  return <Link className={CTA} to="/chat">{home.new_pilgrimage}</Link>;
}
