import type { Dict } from "../i18n/dictionaries";

/** Two-tone Animal Island brand lockup: torii mark, ink first half, teal pill accent. */
export function BrandLockup({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <span className="flex items-center gap-2.5">
      <img src="/images/landing/torii.svg" alt="" width={40} height={40} className="shrink-0" />
      <span className="font-body text-2xl font-black text-ground-ink">{landing.brand_pre}<span className="ml-1 rounded-lg bg-primary px-2 py-0.5 text-primary-ink">{landing.brand_accent}</span></span>
    </span>
  );
}
