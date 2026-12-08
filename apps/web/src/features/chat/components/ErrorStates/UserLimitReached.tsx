import { useId } from "react";
import type { Locale } from "../../../../i18n/locales";
import type { ChatDict } from "../../i18n";
import { ByokSettingsLink } from "./ByokSettingsLink";
import { limitMessage } from "./limit-instant";

type Props = Readonly<{ state: "D19" | "D20"; dict: ChatDict; locale: Locale; resetsAtMs: number | undefined }>;

const TITLE = { D19: "d19Title", D20: "d20Title" } as const;

function ClockMark() {
  return <span aria-hidden="true" className="mt-0.5 [display:grid] size-7 shrink-0 place-items-center rounded-full bg-gold-soft text-fg">
    <svg className="size-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><circle cx="10" cy="10" r="6.5" /><path d="M10 6.5V10l2.5 1.5" /></svg>
  </span>;
}

function LimitText({ state, dict, locale, resetsAtMs, id }: Props & Readonly<{ id: string }>) {
  const copy = dict.errorStates;
  return <div id={id} role="status" aria-atomic="true" className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
    <p className="font-semibold">{copy[TITLE[state]]}</p>
    <p className="text-pretty text-muted-fg">{limitMessage(copy.userLimitMessage, copy.userLimitMessageAt, locale, resetsAtMs)}</p>
  </div>;
}

/** D19 (this member's daily allowance) and D20 (the allowance all members
 * share) differ only in what ran out: both come back at the same instant, and
 * both leave the member's own key as the way to go on before then. */
export function UserLimitReached(props: Props) {
  const id = useId();
  return <div className="chat-user-limit mx-auto grid w-full min-w-0 max-w-[860px] grid-cols-[28px_minmax(0,1fr)] items-start gap-x-3 gap-y-3 py-1 text-sm leading-6 text-fg" data-state={props.state}>
    <ClockMark />
    <LimitText {...props} id={id} />
    <div className="col-start-2 min-w-0"><ByokSettingsLink label={props.dict.errorStates.userLimitAction} descriptionId={id} hook="chat-user-limit__open" /></div>
  </div>;
}
