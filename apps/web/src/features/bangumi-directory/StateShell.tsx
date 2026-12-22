/**
 * `StateShell` — the one washi frame the directory's route-level error and
 * pending surfaces share: the same viewport-spanning ground and editorial
 * column the content views paint, so a failure reads as the same page in a
 * different state instead of a foreign surface. Pure props: the routes wire
 * the retry and the locale.
 */

import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

export function StateShell({ children, className }: Readonly<{ children: ReactNode; className?: string }>) {
  /* A `div`, not `<main>`: the routes it serves nest inside `_stage`, whose
   * shell owns the one `<main>` landmark. */
  return (
    <div className={cn("flex min-h-full w-full flex-col bg-washi text-ink", className)}>
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 py-8 sm:px-6">{children}</div>
    </div>
  );
}
