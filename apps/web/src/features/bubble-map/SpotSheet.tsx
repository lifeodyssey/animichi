import type { AnimeScene } from "@animichi/contract";
import { ANITABI_THUMBNAIL_PLAN } from "@animichi/contract/anitabi-display";
import { type RefObject, useEffect, useRef } from "react";
import { LandmarkShot, type LandmarkCredit, type LandmarkImage } from "../../lib/landmark-shot";
import type { BubbleMapCopy } from "./copy";

type Props = Readonly<{
  region: string;
  scenes: readonly AnimeScene[];
  copy: BubbleMapCopy;
  onClose: () => void;
}>;

/** Only real http(s) URLs may hit `<img src>`: `src=""` re-requests the page itself. */
function hasRenderableShot(url: string | null): url is string {
  if (url === null || !URL.canParse(url)) return false;
  const protocol = new URL(url).protocol;
  return protocol === "https:" || protocol === "http:";
}

function SpotShot({ scene, copy }: Readonly<{ scene: AnimeScene; copy: BubbleMapCopy }>) {
  const url = scene.screenshot_url;
  if (!hasRenderableShot(url)) return <SpotPlaceholder name={scene.name} copy={copy} />;
  return <LandmarkShot image={spotImage(url, scene.name)} credit={spotCredit(scene)} />;
}

function SpotPlaceholder({ name, copy }: Readonly<{ name: string; copy: BubbleMapCopy }>) {
  return (
    <div role="img" aria-label={name} className="grid aspect-video w-full place-items-center rounded-lg bg-[var(--color-muted)] text-xs text-[var(--color-muted-fg)]">
      {copy.noPhoto}
    </div>
  );
}

function spotImage(src: string, alt: string): LandmarkImage {
  return { src, alt, plan: ANITABI_THUMBNAIL_PLAN, className: "aspect-video w-full rounded-lg object-cover" };
}

function spotCredit(scene: AnimeScene): LandmarkCredit {
  return { origin: scene.origin, originUrl: scene.origin_url };
}

function SpotItem({ scene, copy }: Readonly<{ scene: AnimeScene; copy: BubbleMapCopy }>) {
  return (
    <li className="rounded-xl bg-[var(--color-card)] p-2">
      <SpotShot scene={scene} copy={copy} />
      <p className="mb-0 font-bold">{scene.name}</p>
      <p className="my-0 text-sm text-[var(--color-muted-fg)]">{copy.shotCount(scene.shot_count)}</p>
    </li>
  );
}

function SpotList({ scenes, copy }: Readonly<{ scenes: readonly AnimeScene[]; copy: BubbleMapCopy }>) {
  if (scenes.length === 0) {
    return <p className="text-[var(--color-muted-fg)]">{copy.sheetEmpty}</p>;
  }
  return (
    <ul className="m-0 grid list-none gap-3 p-0">
      {scenes.map((scene) => <SpotItem key={scene.id} scene={scene} copy={copy} />)}
    </ul>
  );
}

const CLOSE_BUTTON_CLASS =
  "inline-flex min-h-6 min-w-6 items-center justify-center rounded-md px-2 py-1 text-sm text-[var(--color-muted-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ground-ink";

const SHEET_CLASS =
  "rounded-2xl bg-[var(--color-paper)] p-4 shadow-lg outline-none focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-ground-ink";

function useEscapeToClose(onClose: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, [onClose]);
}

function useInitialFocus(sheetRef: RefObject<HTMLElement | null>, region: string): void {
  useEffect(() => {
    sheetRef.current?.focus();
  }, [sheetRef, region]);
}

function SheetHeader({ title, close, onClose }: Readonly<{ title: string; close: string; onClose: () => void }>) {
  return (
    <header className="mb-3 flex items-center justify-between">
      <h3 className="m-0 text-base">{title}</h3>
      <button type="button" onClick={onClose} className={CLOSE_BUTTON_CLASS}>{close}</button>
    </header>
  );
}

function useSheetDialog(sheetRef: RefObject<HTMLElement | null>, region: string, onClose: () => void): void {
  useEscapeToClose(onClose);
  useInitialFocus(sheetRef, region);
}

/** Shot-angle (機位) sheet for a tapped region; graceful when a spot has no photo. */
export function SpotSheet({ region, scenes, copy, onClose }: Props) {
  const sheetRef = useRef<HTMLElement>(null);
  useSheetDialog(sheetRef, region, onClose);
  return (
    <aside ref={sheetRef} tabIndex={-1} role="dialog" aria-label={copy.sheetTitle(region)} className={SHEET_CLASS}>
      <SheetHeader title={copy.sheetTitle(region)} close={copy.close} onClose={onClose} />
      <SpotList scenes={scenes} copy={copy} />
    </aside>
  );
}
