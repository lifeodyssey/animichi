import "../ui/ui.css";
import { MyRoutes } from "../../features/my-routes/components/MyRoutes";
import { PopularRanking } from "./PopularRanking";
import { SearchBox } from "./SearchBox";

interface AppHomeProps {
  readonly onSearch: (query: string) => void;
}

/** Authenticated App Home: search + マイ巡礼 (whose title row carries 新しい巡礼)
 * + 人気ランキング (spec S5.5). The chat entry is not conditional: a caller with
 * no route yet needs it most, so it rides the my-routes block's own frame. */
export function AppHome({ onSearch }: AppHomeProps) {
  return (
    <main className="min-h-[100dvh] w-full bg-washi text-ink">
      <div className="mx-auto grid max-w-2xl gap-6 px-4 py-8"><SearchBox onSubmit={onSearch} /><MyRoutes /><PopularRanking /></div>
    </main>
  );
}
