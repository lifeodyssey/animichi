import type { ComponentPropsWithoutRef } from "react";

/** Shared fragment target for the root SkipLink (WCAG 2.2 SC 2.4.1). */
export const MAIN_CONTENT_ID = "main-content";

type MainContentProps = Readonly<Omit<ComponentPropsWithoutRef<"main">, "id" | "tabIndex">>;

/** Shared top-level `<main>` landmark that owns `#main-content` and `tabIndex={-1}`
 * so every route exposes one consistent skip target after repeated chrome. */
export function MainContent(props: MainContentProps) {
  return <main id={MAIN_CONTENT_ID} tabIndex={-1} {...props} />;
}
