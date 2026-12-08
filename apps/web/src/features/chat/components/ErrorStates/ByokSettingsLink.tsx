import { Link } from "@tanstack/react-router";
import { BYOK_SETUP_HASH } from "../../byok-journey";
import { useChatSessionId } from "../../ChatReturnTarget";
import { animalActionClass } from "../chat-button-classes";

type Props = Readonly<{
  label: string;
  /** The notice text the link describes itself with. */
  descriptionId: string;
  /** BEM hook of the owning notice, unstyled. */
  hook: string;
}>;

/** The way from a chat notice to the API-key settings; the conversation travels along. */
export function ByokSettingsLink({ label, descriptionId, hook }: Props) {
  const session = useChatSessionId();
  const look = animalActionClass({ appearance: "default", tone: "paper", className: `${hook} [padding:9px_16px]!` });
  return <Link className={look} to="/settings" search={{ session }} hash={BYOK_SETUP_HASH} aria-describedby={descriptionId}>
    {label}
    <svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><path d="m8 5 5 5-5 5" /></svg>
  </Link>;
}
