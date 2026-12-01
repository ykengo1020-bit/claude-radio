import { useState } from "react";
import { CircleCheck, CircleDashed, CirclePlay } from "lucide-react";

import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Tabs } from "@/components/ui/Tabs";
import { useSetting } from "@/stores/settingsStore";

type Status = "unwatched" | "in_progress" | "watched";

export function WatchStatusPage() {
  const [tab, setTab] = useState<Status>("unwatched");
  const threshold = useSetting("watchedThreshold");

  const tabs = [
    { value: "unwatched", label: "未視聴", count: 0 },
    { value: "in_progress", label: "視聴途中", count: 0 },
    { value: "watched", label: "視聴済み", count: 0 },
  ] as const;

  const empty = {
    unwatched: { icon: CircleDashed, title: "未視聴の動画はありません", description: "登録チャンネルの新着動画がここに並びます。" },
    in_progress: { icon: CirclePlay, title: "視聴途中の動画はありません", description: "途中で止めた動画は、クリックすると続きから再生できます。" },
    watched: { icon: CircleCheck, title: "視聴済みの動画はありません", description: `${threshold}% 以上再生した動画が視聴済みになります（設定で変更できます）。` },
  }[tab];

  return (
    <>
      <PageHeader title="視聴状況" subtitle="未視聴の消化や、続きからの再生に" />
      <Tabs label="視聴状態" tabs={tabs} value={tab} onChange={setTab} />
      <EmptyState icon={empty.icon} title={empty.title} description={empty.description} />
    </>
  );
}
