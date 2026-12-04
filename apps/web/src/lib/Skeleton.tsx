import type { HTMLAttributes } from "react";

/**
 * The one placeholder block: the shadcn `Skeleton` (`.claude/rules/css.md`:
 * "Use the shadcn `<Skeleton>` for loading states — never a hand-written
 * `animate-pulse` div"), built on this repository's semantic tokens instead of
 * shadcn's `bg-accent`, which this token layer does not declare.
 *
 * It lives here, not in `components/ui/`, because the state-ownership gate
 * forbids a feature from importing `components/` (feature → UI has no
 * allowlist) and every current caller is a feature. `src/lib/landmark-shot.tsx`
 * is the same shape of shared component.
 *
 * Motion: `globals.css`'s `prefers-reduced-motion` block neutralises scroll
 * behaviour and a named list of components, not every animation, so the
 * standing-still variant is declared here. The pulse is not decoration — it is
 * what tells a sighted reader the block is still coming — so a reduced-motion
 * reader keeps the block and loses only the breathing.
 *
 * Always `aria-hidden`: a placeholder has nothing to read out. The surface that
 * shows one pairs it with its own `role="status"` sentence.
 *
 * No corner of its own: a radius is the caller's, written at the call site. Two
 * equal-specificity radius classes would be decided by the order the stylesheet
 * emits them and not by the order they are written in `className`, and this
 * repository has no `cn`/tailwind-merge to settle it — so a default here would
 * silently override every caller's corner.
 */
const SKELETON = "block bg-muted motion-safe:animate-pulse motion-reduce:animate-none";

export type SkeletonProps = Readonly<HTMLAttributes<HTMLDivElement>>;

export function Skeleton({ className = "", ...rest }: SkeletonProps) {
  return <div aria-hidden="true" className={`${SKELETON} ${className}`.trim()} data-slot="skeleton" {...rest} />;
}
