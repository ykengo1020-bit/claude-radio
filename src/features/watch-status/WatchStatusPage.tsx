import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCheck, CircleCheck, CircleDashed, CirclePlay, Heart, ListEnd, Play, RotateCcw, X } from "lucide-react";

import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Tabs } from "@/components/ui/Tabs";
import { VideoCard } from "@/components/video/VideoCard";
import { usePlayerStore } from "@/features/player/playerStore";
import { errorMessage } from "@/lib/errors";
import { formatDuration, formatRelative } from "@/lib/format";
import { ipc } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { useSetting } from "@/stores/settingsStore";
import { toast } from "@/stores/toastStore";
import type { Video, WatchCounts, WatchFilter, WatchStatus } from "@/types/youtube";
import styles from "./WatchStatusPage.module.css";

const PAGE = 60;

const DURATIONS = [
  { value: "any", label: "長さ: すべて" },
  { value: "short", label: "10 分未満" },
  { value: "mid", label: "10〜30 分" },
  { value: "long", label: "30 分以上" },
] as const;

const PERIODS = [
  { value: "any", label: "投稿: すべて" },
  { value: "7", label: "1 週間以内" },
  { value: "30", label: "1 か月以内" },
  { value: "365", label: "1 年以内" },
] as const;

const SORTS = [
  { value: "default", label: "おすすめ順" },
  { value: "published", label: "投稿が新しい順" },
  { value: "last_played", label: "最後に再生した順" },
  { value: "duration", label: "長い順" },
] as const;

export function WatchStatusPage() {
  const threshold = useSetting("watchedThreshold");
  const channels = useLibraryStore((s) => s.channels);
  const categories = useLibraryStore((s) => s.categories);
  const version = useLibraryStore((s) => s.version);
  const currentStatus = usePlayerStore((s) => s.current?.watchStatus);

  const [tab, setTab] = useState<WatchStatus>("unwatched");
  const [channelId, setChannelId] = useState("all");
  const [categoryId, setCategoryId] = useState("all");
  const [duration, setDuration] = useState<(typeof DURATIONS)[number]["value"]>("any");
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["value"]>("any");
  const [sort, setSort] = useState<(typeof SORTS)[number]["value"]>("default");
  const [videos, setVideos] = useState<Video[]>([]);
  const [counts, setCounts] = useState<WatchCounts>({ unwatched: 0, inProgress: 0, watched: 0 });
  const [hasMore, setHasMore] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const filter = useMemo<WatchFilter>(() => {
    const f: WatchFilter = {};
    if (channelId !== "all") f.channelId = channelId;
    if (categoryId !== "all") f.categoryId = Number(categoryId);
    if (duration === "short") f.maxDuration = 599;
    if (duration === "mid") Object.assign(f, { minDuration: 600, maxDuration: 1800 });
    if (duration === "long") f.minDuration = 1800;
    if (period !== "any") f.publishedAfter = new Date(Date.now() - Number(period) * 86400_000).toISOString();
    if (sort !== "default") f.sort = sort;
    return f;
  }, [channelId, categoryId, duration, period, sort]);

  const load = useCallback(
    async (append = false) => {
      try {
        const [list, c] = await Promise.all([
          ipc.watchList({ ...filter, status: tab, limit: PAGE, offset: append ? videos.length : 0 }),
          ipc.watchCounts(filter),
        ]);
        setVideos((prev) => (append ? [...prev, ...list] : list));
        setHasMore(list.length === PAGE);
        setCounts(c);
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },
    [filter, tab, videos.length],
  );

  useEffect(() => {
    setSelected(new Set());
    void load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, tab, version, currentStatus]);

  const chosen = videos.filter((v) => selected.has(v.id));
  const toggle = (id: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });

  const bulk = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast.success(msg);
      setSelected(new Set());
      await load(false);
      void usePlayerStore.getState().refreshQueue();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const tabs = [
    { value: "unwatched", label: "未視聴", count: counts.unwatched },
    { value: "in_progress", label: "視聴途中", count: counts.inProgress },
    { value: "watched", label: "視聴済み", count: counts.watched },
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

      <div className={styles.filters}>
        <Select
          label="チャンネル"
          value={channelId}
          options={[{ value: "all", label: "チャンネル: すべて" }, ...channels.map((c) => ({ value: c.id, label: c.title }))]}
          onChange={setChannelId}
        />
        <Select
          label="カテゴリー"
          value={categoryId}
          options={[{ value: "all", label: "カテゴリー: すべて" }, ...categories.map((c) => ({ value: String(c.id), label: c.name }))]}
          onChange={setCategoryId}
        />
        <Select label="長さ" value={duration} options={DURATIONS} onChange={setDuration} />
        <Select label="投稿日時" value={period} options={PERIODS} onChange={setPeriod} />
        <Select label="並び順" value={sort} options={SORTS} onChange={setSort} />
        {videos.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setSelected(selected.size === videos.length ? new Set() : new Set(videos.map((v) => v.id)))}>
            {selected.size === videos.length ? "選択を解除" : "すべて選択"}
          </Button>
        )}
      </div>

      {selected.size > 0 && (
        <div className={styles.bulk}>
          <span className={styles.bulkCount}>{selected.size} 件を選択中</span>
          <Button size="sm" icon={<Play size={13} />} onClick={() => void usePlayerStore.getState().playNow(chosen)}>
            再生
          </Button>
          <Button size="sm" icon={<ListEnd size={13} />} onClick={() => void bulk(() => ipc.queueAdd(chosen.map((v) => v.id), "end"), "キューに追加しました")}>
            キューに追加
          </Button>
          <Button
            size="sm"
            icon={<Heart size={13} />}
            onClick={() => void bulk(() => Promise.all(chosen.map((v) => ipc.favoriteSet(v.id, true))), "お気に入りに追加しました")}
          >
            お気に入り
          </Button>
          {tab !== "watched" && (
            <Button
              size="sm"
              icon={<CheckCheck size={13} />}
              onClick={() =>
                void bulk(
                  () => ipc.watchSetStatus([...selected], "watched").then(() => useLibraryStore.getState().overrideStatus([...selected], "watched")),
                  "視聴済みにしました",
                )
              }
            >
              視聴済みにする
            </Button>
          )}
          {tab !== "unwatched" && (
            <Button
              size="sm"
              icon={<RotateCcw size={13} />}
              onClick={() =>
                void bulk(
                  () => ipc.watchSetStatus([...selected], "unwatched").then(() => useLibraryStore.getState().overrideStatus([...selected], "unwatched")),
                  "未視聴に戻しました",
                )
              }
            >
              未視聴に戻す
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={<X size={13} />} onClick={() => setSelected(new Set())}>
            解除
          </Button>
        </div>
      )}

      {videos.length === 0 ? (
        <EmptyState icon={empty.icon} title={empty.title} description={empty.description} />
      ) : (
        <div className={styles.grid}>
          {videos.map((v) => (
            <div key={v.id} className={styles.cell} data-selected={selected.has(v.id) || undefined}>
              <input type="checkbox" className={styles.check} aria-label="選択" checked={selected.has(v.id)} onChange={(e) => toggle(v.id, e.target.checked)} />
              <VideoCard
                video={v}
                onChanged={() => void load(false)}
                meta={[
                  formatDuration(v.durationSec),
                  v.watchStatus === "in_progress" && `${formatDuration(v.positionSec)} まで（${Math.round(v.progress * 100)}%）`,
                  v.watchStatus === "watched" && `${Math.round(Math.max(v.progress, 0.9) * 100)}% 視聴`,
                  v.lastPlayedAt ? `${formatRelative(v.lastPlayedAt)}に再生` : v.publishedAt && `${formatRelative(v.publishedAt)}に投稿`,
                ]
                  .filter(Boolean)
                  .join("・")}
              />
            </div>
          ))}
        </div>
      )}
      {hasMore && (
        <div className={styles.more}>
          <Button onClick={() => void load(true)}>もっと見る</Button>
        </div>
      )}
    </>
  );
}
