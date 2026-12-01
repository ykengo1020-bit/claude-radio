import { useState } from "react";
import { Search, Sparkles } from "lucide-react";

import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Tabs } from "@/components/ui/Tabs";

type Mode = "videos" | "channels" | "live" | "playlists" | "ai";

const TABS = [
  { value: "videos", label: "動画" },
  { value: "channels", label: "チャンネル" },
  { value: "live", label: "ライブ配信" },
  { value: "playlists", label: "プレイリスト" },
  { value: "ai", label: "Claude に聞く" },
] as const;

export function DiscoverPage() {
  const [mode, setMode] = useState<Mode>("videos");
  return (
    <>
      <PageHeader title="見つける" subtitle="YouTube から番組を探します" />
      <Tabs label="検索の種類" tabs={TABS} value={mode} onChange={setMode} />
      {mode === "ai" ? (
        <EmptyState
          icon={Sparkles}
          title="自然言語で探す"
          description="「30分以上のゲーム実況」「落ち着いたラジオ」のように話しかけて探せます。Phase 6 で有効になります。"
        />
      ) : (
        <EmptyState
          icon={Search}
          title="検索は Phase 2 で有効になります"
          description="YouTube Data API と接続し、動画・チャンネル・ライブ配信・プレイリストを検索できるようにします。"
        />
      )}
    </>
  );
}
