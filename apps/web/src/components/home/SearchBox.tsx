import type { ChangeEvent, KeyboardEvent } from "react";
import { useState } from "react";
import { useDict } from "../../i18n/LocaleProvider";

interface SearchBoxProps {
  readonly onSubmit: (query: string) => void;
}

function useSearchBox(onSubmit: (query: string) => void) {
  const [query, setQuery] = useState("");
  const submit = () => { onSubmit(query.trim()); };
  const onChange = (event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value); };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => { if (event.key === "Enter") submit(); };
  return { query, submit, onChange, onKeyDown };
}

const INPUT = "ui-tap-input v4-focus-ring min-h-11 w-full flex-1 rounded-xl border border-hairline bg-surface px-4 text-body text-ink outline-none placeholder:text-ink-secondary";
const BUTTON = "ui-tap v4-focus-ring inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-inari px-5 text-body font-medium text-on-inari transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none hover:bg-inari-pressed active:bg-inari-pressed";

/** App Home search box: submits the query into `/chat` (spec S5.5, reuses S1.1 A2).
 * Stacked on a phone so the input owns the full width and the primary CTA
 * never wraps to three lines; one flat row from `sm` up (V1). */
export function SearchBox({ onSubmit }: SearchBoxProps) {
  const home = useDict().home;
  const box = useSearchBox(onSubmit);
  return (
    <div className="flex w-full flex-col gap-2 sm:flex-row">
      <input type="search" className={INPUT} value={box.query} placeholder={home.search_placeholder} aria-label={home.search_placeholder} onChange={box.onChange} onKeyDown={box.onKeyDown} />
      <button type="button" className={BUTTON} onClick={box.submit}>{home.search_cta}</button>
    </div>
  );
}
