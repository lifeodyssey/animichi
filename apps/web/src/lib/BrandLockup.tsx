import type { Dict } from "../i18n/dictionaries";

const TONE = {
  ground: { icon: 40, text: "text-2xl text-ground-ink" },
  surface: { icon: 32, text: "text-xl text-fg" },
} as const;

/** Two-tone brand lockup: torii mark, ink first half, teal pill accent. */
export function BrandLockup({ landing, tone = "ground" }: Readonly<{ landing: Dict["landing"]; tone?: "ground" | "surface" }>) {
  const style = TONE[tone];
  return (
    <span className="flex items-center gap-2.5">
      <img src="/images/landing/torii.svg" alt="" width={style.icon} height={style.icon} className="shrink-0" />
      <span className={`font-body font-black ${style.text}`}>{landing.brand_pre}<span className="ml-1 rounded-lg bg-primary px-2 py-0.5 text-primary-ink">{landing.brand_accent}</span></span>
    </span>
  );
}
