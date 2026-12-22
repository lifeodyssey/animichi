/**
 * Washi `Button` — the one interactive control shape for the v4 workbench,
 * built on `@base-ui/react` Button (ADR-0012 §2). Flat Kyoto washi: a paper
 * ground, a 1px hairline border, the Inari vermilion accent family, no
 * gradients, no 3D press ledges. Interactive states read through the token
 * utilities only; the 44px tap floor, the double focus ring and
 * motion-reduced transitions are the standing v4 contracts.
 */

import { Button as BaseButton } from "@base-ui/react/button";
import "./ui.css";
import type { ComponentPropsWithoutRef, Ref } from "react";
import { cn } from "../../lib/utils";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "destructive" | "icon";

export type ButtonProps = Readonly<
  Omit<ComponentPropsWithoutRef<typeof BaseButton>, "className"> & {
    variant?: ButtonVariant;
    /** Busy state: blocks presses, shows the spinner and reports `aria-busy`. */
    loading?: boolean;
    className?: string;
    /** React 19 passes `ref` as a plain prop; it must reach `BaseButton` or
     * Base UI consumers rendering a `Button` as their element (e.g. a
     * `Dialog.Trigger`) cannot attach — and focus restoration on close
     * silently breaks. */
    ref?: Ref<HTMLButtonElement>;
  }
>;

/* Shared control shape: the 44px tap floor comes from `.ui-tap` in `ui.css`
 * (unlayered hook — see the comment there for why a utility cannot win),
 * plus the v4 double focus ring, enter-token press feedback and no motion
 * under `prefers-reduced-motion`. */
/* A disabled control is quiet paper, never a washed-out version of the
 * accent: the FE-T4 QA measured the opacity-50 vermilion at a washed pink
 * (#DC9491) that failed both the palette law and its own contrast. The
 * disabled grounds fold into the SAME state layer Tailwind orders after
 * hover/active, so a hovered disabled button can never light up — every
 * variant reads hairline + subtle paper + secondary ink (6.06:1). */
const CONTROL_BASE =
  "ui-tap inline-flex items-center justify-center gap-2 rounded-full border border-transparent px-5 py-2 text-body font-medium transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none v4-focus-ring select-none disabled:cursor-not-allowed disabled:border-hairline disabled:bg-surface-subtle disabled:text-ink-secondary";

/* Flat washi controls have no third accent step: hover and press share the
 * `*-pressed` ground, and the press itself reads through the same frame —
 * the honest documentation of that choice lives in the PrimitivesGallery. */
const VARIANT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary: "bg-inari text-on-inari hover:bg-inari-pressed active:bg-inari-pressed",
  secondary: "border border-hairline bg-washi text-ink hover:bg-surface-subtle active:bg-surface-subtle",
  ghost: "text-ink hover:bg-surface-subtle active:bg-surface-subtle",
  destructive: "bg-negative text-on-inari",
  icon: "ui-tap-icon border border-hairline bg-washi text-ink hover:bg-surface-subtle active:bg-surface-subtle px-2",
};

function spinnerRing(): string {
  return "h-4 w-4 shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none opacity-70";
}

function Spinner() {
  return <span aria-hidden="true" className={spinnerRing()} />;
}

/** Busy presses never reach the handler: a native-disabled button blocks both
 * pointer and keyboard activation, so `loading` folds into `disabled`. */
export function Button({ variant = "primary", loading = false, disabled, className, children, ref, ...rest }: ButtonProps) {
  const blocked = disabled === true || loading;
  const classes = cn(CONTROL_BASE, VARIANT_CLASSES[variant], className);
  return (
    <BaseButton {...rest} ref={ref} disabled={blocked} aria-busy={loading || undefined} className={classes}>
      {loading ? <Spinner /> : null}
      {children}
    </BaseButton>
  );
}
