import { Link } from "@tanstack/react-router";
import { MainContent } from "../lib/MainContent";

type Props = Readonly<{ titleId: string; title: string; message: string; home: string }>;

/** A branded page with no route of its own: what happened, and the way home. */
export function StandalonePage({ titleId, title, message, home }: Props) {
  return (
    <MainContent className="app-shell hero compact" aria-labelledby={titleId}>
      <p className="eyebrow">Animichi</p>
      <h1 id={titleId}>{title}</h1>
      <p className="tagline">{message}</p>
      <Link className="home-link" to="/">{home}</Link>
    </MainContent>
  );
}
