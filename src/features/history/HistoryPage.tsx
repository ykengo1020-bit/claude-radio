import { useCallback, useEffect, useState } from "react";
import { History, Trash2, X } from "lucide-react";

import { PageHeader } from "@/components/layout/PageHeader";
import { Button, IconButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { VideoRow } from "@/components/video/VideoRow";
import { usePlayerStore } from "@/features/player/playerStore";
import { errorMessage } from "@/lib/errors";
import { formatDuration } from "@/lib/format";
import { ipc } from "@/lib/ipc";
import { toast } from "@/stores/toastStore";
import type { HistoryEntry } from "@/types/youtube";
import styles from "./HistoryPage.module.css";

const PAGE = 100;
const SOURCE = { manual: "", radio: "ラジオ", ai: "AI", queue: "キュー" } as Record<string, string>;

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const diff = Math.floor((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86400_000);
  if (diff === 0) return "今日";
  if (diff === 1) return "昨日";
  return d.toLocaleDateString("ja-JP", { month: "long", day: "numeric", weekday: "short" });
}

export function HistoryPage() {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const currentId = usePlayerStore((s) => s.current?.id);

  const load = useCallback(async (append = false) => {
    try {
      const list = await ipc.historyList(PAGE, append ? entries.length : 0);
      setEntries((prev) => (append ? [...prev, ...list] : list));
      setHasMore(list.length === PAGE);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, [entries.length]);

  useEffect(() => {
    void load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId]);

  const removeEntry = async (e: HistoryEntry) => {
    try {
      await ipc.historyRemoveEntry(e.id);
      setEntries((list) => list.filter((x) => x.id !== e.id));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const clear = async () => {
    if (!window.confirm("再生履歴をすべて消去しますか？（視聴状態は残ります）")) return;
    try {
      await ipc.historyClear();
      setEntries([]);
      toast.info("再生履歴を消去しました");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const groups: { label: string; items: HistoryEntry[] }[] = [];
  for (const e of entries) {
    const label = dayLabel(e.playedAt);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push(e);
    else groups.push({ label, items: [e] });
  }

  return (
    <>
      <PageHeader
        title="履歴"
        subtitle="× でその記録を、メニューの「履歴から削除」でその動画の記録と途中の再生位置をまとめて消せます"
        actions={
          entries.length > 0 ? (
            <Button variant="ghost" icon={<Trash2 size={14} />} onClick={() => void clear()}>
              履歴を消去
            </Button>
          ) : undefined
        }
      />
      {entries.length === 0 ? (
        <EmptyState icon={History} title="再生履歴はまだありません" description="10 秒以上再生した動画が記録されます。間違えて開いた動画は記録されません。" />
      ) : (
        groups.map((g) => (
          <section key={g.label} className={styles.group}>
            <h2 className={styles.day}>{g.label}</h2>
            {g.items.map((e) => (
              <VideoRow
                key={e.id}
                video={e.video}
                onChanged={() => void load(false)}
                trailing={
                  <IconButton label="この記録を削除" size="sm" onClick={() => void removeEntry(e)}>
                    <X size={14} />
                  </IconButton>
                }
                meta={[
                  new Date(e.playedAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }),
                  e.listenedSec > 0 && `${formatDuration(e.listenedSec)} まで`,
                  SOURCE[e.source],
                ]
                  .filter(Boolean)
                  .join("・")}
              />
            ))}
          </section>
        ))
      )}
      {hasMore && (
        <div className={styles.more}>
          <Button onClick={() => void load(true)}>もっと見る</Button>
        </div>
      )}
    </>
  );
}
