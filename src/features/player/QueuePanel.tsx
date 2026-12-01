import { useState, type DragEvent } from "react";
import { GripVertical, ListX, Radio, Trash2, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { VideoRow } from "@/components/video/VideoRow";
import { formatDuration } from "@/lib/format";
import { usePlayerStore } from "./playerStore";
import styles from "./QueuePanel.module.css";

const ADDED_BY = { user: "", auto: "ラジオ", ai: "AI" } as const;

/** 再生キューの表示・編集（ドラッグで並べ替え） */
export function QueuePanel({ compact }: { compact?: boolean }) {
  const queue = usePlayerStore((s) => s.queue);
  const station = usePlayerStore((s) => s.station);
  const refilling = usePlayerStore((s) => s.refilling);
  const { playItem, removeItem, moveItem, clearQueue, stopStation } = usePlayerStore.getState();
  const [dragId, setDragId] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [showPlayed, setShowPlayed] = useState(false);

  const curIndex = queue.items.findIndex((i) => i.id === queue.currentId);
  const played = curIndex > 0 ? queue.items.slice(0, curIndex) : [];
  const rest = curIndex >= 0 ? queue.items.slice(curIndex) : queue.items;
  const upcomingSec = rest.slice(1).reduce((a, i) => a + (i.video.durationSec ?? 0), 0);

  const onDrop = (e: DragEvent, index: number) => {
    e.preventDefault();
    if (dragId != null) void moveItem(dragId, index);
    setDragId(null);
    setOverIndex(null);
  };

  if (queue.items.length === 0) {
    return <EmptyState compact={compact} icon={ListX} title="再生キューは空です" description="動画のメニューから「キューに追加」できます。" />;
  }

  return (
    <div className={styles.panel}>
      {station && (
        <div className={styles.station}>
          <Radio size={14} />
          <span className={styles.stationName}>{station.name}</span>
          <span className={styles.muted}>{refilling ? "選曲中…" : "自動で補充します"}</span>
          <IconButton label="ラジオを止める" size="sm" onClick={stopStation}>
            <X size={14} />
          </IconButton>
        </div>
      )}
      <div className={styles.toolbar}>
        <span className={styles.muted}>
          残り {Math.max(0, rest.length - 1)} 件{upcomingSec > 0 && `・${formatDuration(upcomingSec)}`}
        </span>
        <div className={styles.toolbarActions}>
          {played.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setShowPlayed((v) => !v)}>
              再生済み {played.length}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => void clearQueue(played.length ? "played" : "upcoming")}>
            {played.length ? "再生済みを消去" : "残りを消去"}
          </Button>
        </div>
      </div>

      <div className={styles.list}>
        {showPlayed &&
          played.map((item) => (
            <VideoRow key={item.id} video={item.video} compact dim onPlay={() => void playItem(item.id)} />
          ))}
        {rest.map((item, i) => {
          const index = (curIndex >= 0 ? curIndex : 0) + i;
          const isCurrent = item.id === queue.currentId;
          return (
            <div
              key={item.id}
              className={styles.item}
              data-over={overIndex === index || undefined}
              draggable={!isCurrent}
              onDragStart={() => setDragId(item.id)}
              onDragOver={(e) => {
                e.preventDefault();
                setOverIndex(index);
              }}
              onDragLeave={() => setOverIndex(null)}
              onDrop={(e) => onDrop(e, index)}
            >
              {isCurrent && <p className={styles.label}>再生中</p>}
              {i === 1 && <p className={styles.label}>次に再生</p>}
              <VideoRow
                video={item.video}
                compact={compact}
                active={isCurrent}
                onPlay={() => void playItem(item.id)}
                leading={
                  !isCurrent ? (
                    <span className={styles.grip} aria-hidden>
                      <GripVertical size={14} />
                    </span>
                  ) : undefined
                }
                meta={[item.video.channelTitle, formatDuration(item.video.durationSec), ADDED_BY[item.addedBy]].filter(Boolean).join("・")}
                trailing={
                  !isCurrent ? (
                    <IconButton label="キューから外す" size="sm" onClick={() => void removeItem(item.id)}>
                      <X size={14} />
                    </IconButton>
                  ) : undefined
                }
              />
            </div>
          );
        })}
      </div>
      {!compact && (
        <div className={styles.footer}>
          <Button size="sm" variant="danger" icon={<Trash2 size={13} />} onClick={() => window.confirm("キューをすべて消去しますか？") && void clearQueue("all")}>
            すべて消去
          </Button>
        </div>
      )}
    </div>
  );
}
