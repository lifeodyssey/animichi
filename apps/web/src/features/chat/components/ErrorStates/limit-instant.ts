import type { Locale } from "../../../../i18n/locales";

/** The shared UTC-midnight recovery, said in the visitor's own clock — with
 * the timeless fallback for when the server sent no instant. Mirrors
 * `quotaNotice` in QuotaExhausted.tsx. */
export function limitMessage(message: string, messageAt: string, locale: Locale, resetsAtMs: number | undefined): string {
  if (resetsAtMs === undefined || !Number.isFinite(new Date(resetsAtMs).getTime())) return message;
  const instant = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(resetsAtMs);
  return messageAt.replace("{time}", instant);
}
