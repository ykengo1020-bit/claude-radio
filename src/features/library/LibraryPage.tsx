import { useState } from "react";
import { Heart, ListMusic, ListVideo } from "lucide-react";

import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Tabs } from "@/components/ui/Tabs";

type Tab = "favorites" | "playlists" | "queue";

const TABS = [
  { value: "favorites", label: "お気に入り" },
  { value: "playlists", label: "プレイリスト" },
  { value: "queue", label: "再生キュー" },
] as const;

const EMPTY = {
  favorites: { icon: Heart, title: "お気に入りはまだありません", description: "動画の ♡ を押すとここに保存されます。" },
  playlists: { icon: ListVideo, title: "保存したプレイリストはありません", description: "YouTube のプレイリストを保存したり、自分で作成できます。" },
  queue: { icon: ListMusic, title: "再生キューは空です", description: "キューはアプリを終了しても保存されます。" },
} as const;

export function LibraryPage() {
  const [tab, setTab] = useState<Tab>("favorites");
  const e = EMPTY[tab];
  return (
    <>
      <PageHeader title="ライブラリ" />
      <Tabs label="ライブラリ" tabs={TABS} value={tab} onChange={setTab} />
      <EmptyState icon={e.icon} title={e.title} description={e.description} />
    </>
  );
}
