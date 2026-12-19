import type { ChangeEvent, KeyboardEvent } from "react";
import { useState } from "react";
import { useDict } from "../../i18n/LocaleProvider";

interface SearchBoxProps {
  readonly onSubmit: (query: string) => void;
}

function useSearchBox(onSubmit: (query: string) => void) {
  const [query, setQuery] = useState("");
  const submit = () => { const trimmed = query.trim(); if (trimmed) onSubmit(trimmed); };
  const onChange = (event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value); };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => { if (event.key === "Enter") submit(); };
  return { query, submit, onChange, onKeyDown };
}

/** App Home search box: Animal Island input + gold primary CTA that submits
 * non-empty queries into `/chat` (spec S5.5, reuses S1.1 A2). */
export function SearchBox({ onSubmit }: SearchBoxProps) {
  const home = useDict().home;
  const box = useSearchBox(onSubmit);
  return (
    <div className="home-search">
      <span className="animal-input-wrapper animal-input-large flex-1 focus-within:ring-2 focus-within:ring-focus"><input type="search" className="animal-input-control" value={box.query} placeholder={home.search_placeholder} aria-label={home.search_placeholder} onChange={box.onChange} onKeyDown={box.onKeyDown} /></span>
      <span className="home-gold-cta"><button type="button" className="animal-btn animal-btn-primary animal-btn-large home-focus min-h-[44px] w-full sm:w-auto" onClick={box.submit}>{home.search_cta}</button></span>
    </div>
  );
}
