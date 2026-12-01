import { History } from "lucide-react";

import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";

export function HistoryPage() {
  return (
    <>
      <PageHeader title="履歴" />
      <EmptyState icon={History} title="再生履歴はまだありません" description="再生した動画が日付ごとに表示されます。" />
    </>
  );
}
