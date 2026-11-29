import { MyRoutes } from "../../features/my-routes/components/MyRoutes";
import { NewPilgrimageEntry } from "./NewPilgrimageEntry";
import { PopularRanking } from "./PopularRanking";
import { SearchBox } from "./SearchBox";

interface AppHomeProps {
  readonly onSearch: (query: string) => void;
}

/** Authenticated App Home: search + 新しい巡礼 + マイ巡礼 + 人気ランキング
 * (spec S5.5). The chat entry is not conditional: a caller with no route yet
 * needs it most. */
export function AppHome({ onSearch }: AppHomeProps) {
  return (
    <main className="mx-auto grid max-w-2xl gap-6 px-4 py-8">
      <SearchBox onSubmit={onSearch} />
      <NewPilgrimageEntry />
      <MyRoutes />
      <PopularRanking />
    </main>
  );
}
