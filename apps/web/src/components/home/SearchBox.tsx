import type { ChangeEvent, KeyboardEvent } from "react";
import { useRef, useState } from "react";
import { useDict } from "../../i18n/LocaleProvider";

interface SearchBoxProps {
  readonly onSubmit: (query: string) => void;
}

function useSearchBox(onSubmit: (query: string) => void) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const submit = () => { const trimmed = query.trim(); if (trimmed) onSubmit(trimmed); else inputRef.current?.focus(); };
  const onChange = (event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value); };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => { if (event.key === "Enter") submit(); };
  return { query, inputRef, submit, onChange, onKeyDown };
}

/** App Home search box: submits non-empty queries into `/chat` (spec S5.5,
 * reuses S1.1 A2), focusing the input gracefully on empty submit. */
export function SearchBox({ onSubmit }: SearchBoxProps) {
  const home = useDict().home;
  const box = useSearchBox(onSubmit);
  return (
    <div className="flex items-center gap-2 rounded-2xl border border-border-soft bg-card p-2 shadow-sm focus-within:ring-2 focus-within:ring-focus">
      <input ref={box.inputRef} type="search" className="min-h-[44px] min-w-0 flex-1 rounded-xl bg-transparent px-3 py-2 text-fg outline-none" value={box.query} placeholder={home.search_placeholder} aria-label={home.search_placeholder} onChange={box.onChange} onKeyDown={box.onKeyDown} />
      <button type="button" className="home-focus min-h-[44px] shrink-0 cursor-pointer rounded-xl bg-primary px-4 py-2 font-bold text-primary-ink hover:bg-primary-hover" onClick={box.submit}>{home.search_cta}</button>
    </div>
  );
}
