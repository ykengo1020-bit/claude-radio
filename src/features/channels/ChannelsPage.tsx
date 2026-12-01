import { Tv } from "lucide-react";

import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";

export function ChannelsPage() {
  return (
    <>
      <PageHeader title="マイチャンネル" subtitle="YouTube の登録とは別に、このアプリだけのチャンネルリストを作れます" />
      <EmptyState
        icon={Tv}
        title="チャンネルはまだありません"
        description="チャンネルURL・チャンネルID・@ハンドル・検索結果・再生中の動画から追加できるようにします（Phase 3）。カテゴリーやメモも付けられます。"
      />
    </>
  );
}
