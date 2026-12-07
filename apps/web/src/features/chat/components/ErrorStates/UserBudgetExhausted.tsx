import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { BYOK_SETUP_HASH } from "../../byok-journey";
import { useChatSessionId } from "../../ChatReturnTarget";
import type { ChatDict } from "../../i18n";
import type { Locale } from "../../../../i18n/locales";
import { animalActionClass } from "../chat-button-classes";
import { limitMessage } from "./limit-instant";

type Props = Readonly<{ dict: ChatDict; locale: Locale; resetsAtMs: number | undefined }>;

const SETTINGS = animalActionClass({ appearance: "default", tone: "paper", className: "chat-user-budget-exhausted__open [padding:9px_16px]!" });

function BudgetMark() {
  return <span aria-hidden="true" className="mt-0.5 [display:grid] size-7 shrink-0 place-items-center rounded-full bg-gold-soft text-fg">
    <svg className="size-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round"><circle cx="10" cy="10" r="6.5" /><path d="M8 7.5v5m4-5v5" /></svg>
  </span>;
}

function SettingsAction({ dict, descriptionId }: Readonly<{ dict: ChatDict; descriptionId: string }>) {
  const session = useChatSessionId();
  return <Link className={SETTINGS} to="/settings" search={{ session }} hash={BYOK_SETUP_HASH} aria-describedby={descriptionId}>
    {dict.byok.openSettings}
    <svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round"><path d="m8 5 5 5-5 5" /></svg>
  </Link>;
}

function UserBudgetNotice({ dict, locale, resetsAtMs, descriptionId }: Props & Readonly<{ descriptionId: string }>) {
  const copy = dict.errorStates;
  return <>
    <BudgetMark />
    <div id={descriptionId} role="status" aria-atomic="true" className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
      <p className="font-semibold">{copy.d20Title}</p>
      <p className="text-pretty text-muted-fg">{limitMessage(copy.d20Message, copy.d20MessageAt, locale, resetsAtMs)}</p>
    </div>
  </>;
}

/** D20 — the shared signed-in dollar ceiling is spent: every member's
 * platform-paid turn pauses together, so the strip states the pause and hands
 * over the settings deep-link — a member wiring their own key is the only
 * path that does not wait for midnight. */
export function UserBudgetExhausted({ dict, locale, resetsAtMs }: Props) {
  const descriptionId = useId();
  return <div className="chat-user-budget-exhausted grid min-w-0 grid-cols-[28px_minmax(0,1fr)] items-start gap-x-3 gap-y-3 py-1 text-sm leading-6 text-fg" data-state="D20">
    <UserBudgetNotice dict={dict} locale={locale} resetsAtMs={resetsAtMs} descriptionId={descriptionId} />
    <div className="col-start-2 min-w-0"><SettingsAction dict={dict} descriptionId={descriptionId} /></div>
  </div>;
}
