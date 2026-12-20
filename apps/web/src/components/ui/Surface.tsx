/**
 * Washi `Surface` — the flat paper container every v4 surface composes on.
 * Kyoto washi minimalism: one ground per elevation, one 1px hairline border,
 * no shadows, no gradients, and never a card nested inside a card — the
 * elevation is chosen by picking the right variant once. `washi` is the
 * page-paper floor, `paper` the raised white surface, `subtle` the recessed
 * reading ground.
 */

import type { HTMLAttributes, ReactNode } from "react";
import "./ui.css";
import { cn } from "../../lib/utils";

export type SurfaceVariant = "washi" | "paper" | "subtle";

export type SurfaceProps = Readonly<
  HTMLAttributes<HTMLDivElement> & {
    variant?: SurfaceVariant;
    children: ReactNode;
  }
>;

const VARIANT_CLASSES: Readonly<Record<SurfaceVariant, string>> = {
  washi: "border border-hairline bg-washi",
  paper: "border border-hairline bg-surface",
  subtle: "border border-hairline bg-surface-subtle",
};

export function Surface({ variant = "paper", className, children, ...rest }: SurfaceProps) {
  return (
    <div {...rest} className={cn("rounded-2xl p-4", VARIANT_CLASSES[variant], className)}>
      {children}
    </div>
  );
}
