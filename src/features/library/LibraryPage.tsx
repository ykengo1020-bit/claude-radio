import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Clock, Heart, ListVideo, Play, Shuffle, Trash2, X } from "lucide-react";

import { PageHeader } from "@/components/layout/PageHeader";
import { Button, IconButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Tabs } from "@/components/ui/Tabs";
import { VideoGrid } from "@/components/video/VideoCard";
import { VideoRow } from "@/components/video/VideoRow";
import { usePlayerStore } from "@/features/player/playerStore";
import { forRandomPlay } from "@/features/radio/watchedFilter";
import { QueuePanel } from "@/features/player/QueuePanel";
import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import type { Playlist, Video } from "@/types/youtube";
import styles from "./LibraryPage.module.css";

type Tab = "favorites" | "playlists" | "queue";

const TABS = [
  { value: "favorites", label: "お気に入り" },
  { value: "playlists", label: "プレイリスト" },
  { value: "queue", label: "再生キュー" },
] as const;

export function LibraryPage() {
  const [tab, setTab] = useState<Tab>("favorites");
  return (
    <>
      <PageHeader title="ライブラリ" />
      <Tabs label="ライブラリ" tabs={TABS} value={tab} onChange={setTab} />
      <div className={styles.body}>
        {tab === "favorites" && <Favorites />}
        {tab === "playlists" && <Playlists />}
        {tab === "queue" && (
          <div className={styles.queue}>
            <QueuePanel />
          </div>
        )}
      </div>
    </>
  );
}

function Favorites() {
  const [videos, setVideos] = useState<Video[] | null>(null);
  const version = useLibraryStore((s) => s.version);
  const load = useCallback(() => void ipc.favoritesList().then(setVideos).catch((e) => toast.error(errorMessage(e))), []);
  useEffect(load, [load, version]);
  if (videos && videos.length === 0) {
    return <EmptyState icon={Heart} title="お気に入りはまだありません" description="動画のメニュー（…）から追加できます。" />;
  }
  return (
    <>
      {videos && videos.length > 0 && (
        <div className={styles.actions}>
          <Button variant="primary" icon={<Play size={14} />} onClick={() => void usePlayerStore.getState().playNow(videos)}>
            すべて再生
          </Button>
          <Button icon={<Shuffle size={14} />} onClick={() => void usePlayerStore.getState().playNow(forRandomPlay(videos))}>
            シャッフル再生
          </Button>
        </div>
      )}
      <VideoGrid videos={videos ?? []} onChanged={load} />
    </>
  );
}

function Playlists() {
  const playlists = useLibraryStore((s) => s.playlists);
  const bump = useLibraryStore((s) => s.bump);
  const [open, setOpen] = useState<Playlist | null>(null);

  useEffect(() => {
    void useLibraryStore.getState().load();
  }, []);

  if (open) {
    const fresh = playlists.find((p) => p.id === open.id) ?? open;
    return <PlaylistDetail playlist={fresh} onBack={() => setOpen(null)} onDeleted={() => { setOpen(null); bump(); }} />;
  }

  return (
    <div className={styles.playlistGrid}>
      {playlists.map((p) => (
        <button key={p.id} type="button" className={styles.playlist} onClick={() => setOpen(p)}>
          <div className={styles.cover}>
            {p.thumbnailUrl ? <img src={p.thumbnailUrl} alt="" /> : p.systemKey ? <Clock size={28} /> : <ListVideo size={28} />}
          </div>
          <p className={styles.playlistName}>{p.name}</p>
          <p className={styles.muted}>
            {p.itemCount} 本{p.youtubePlaylistId ? "・YouTube から保存" : ""}
          </p>
        </button>
      ))}
      {playlists.length <= 1 && (
        <p className={styles.hint}>動画のメニューの「プレイリストに追加…」や、「見つける」で開いた YouTube のプレイリストの「ライブラリに保存」で増やせます。</p>
      )}
    </div>
  );
}

function PlaylistDetail({ playlist, onBack, onDeleted }: { playlist: Playlist; onBack: () => void; onDeleted: () => void }) {
  const [videos, setVideos] = useState<Video[]>([]);
  const bump = useLibraryStore((s) => s.bump);
  const load = useCallback(() => void ipc.playlistItems(playlist.id).then(setVideos).catch((e) => toast.error(errorMessage(e))), [playlist.id]);
  useEffect(load, [load]);

  const remove = async (v: Video) => {
    try {
      await ipc.playlistRemoveVideo(playlist.id, v.id);
      load();
      bump();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const del = async () => {
    if (!window.confirm(`プレイリスト「${playlist.name}」を削除しますか？（動画自体は削除されません）`)) return;
    try {
      await ipc.playlistDelete(playlist.id);
      onDeleted();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const playable = videos.filter((v) => v.liveStatus !== "upcoming");

  return (
    <div>
      <div className={styles.detailHead}>
        <IconButton label="戻る" onClick={onBack}>
          <ArrowLeft size={18} />
        </IconButton>
        <div className={styles.detailText}>
          <h2 className={styles.detailTitle}>{playlist.name}</h2>
          <p className={styles.muted}>{videos.length} 本</p>
        </div>
        <Button variant="primary" icon={<Play size={14} />} disabled={!playable.length} onClick={() => void usePlayerStore.getState().playNow(playable)}>
          すべて再生
        </Button>
        <Button icon={<Shuffle size={14} />} disabled={!playable.length} onClick={() => void usePlayerStore.getState().playNow(forRandomPlay(playable))}>
          シャッフル
        </Button>
        {!playlist.systemKey && (
          <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => void del()}>
            削除
          </Button>
        )}
      </div>
      {videos.length === 0 ? (
        <EmptyState compact icon={ListVideo} title="動画がありません" />
      ) : (
        videos.map((v, i) => (
          <VideoRow
            key={v.id}
            video={v}
            onChanged={load}
            leading={<span className={styles.index}>{i + 1}</span>}
            trailing={
              <IconButton label="プレイリストから外す" size="sm" onClick={() => void remove(v)}>
                <X size={14} />
              </IconButton>
            }
          />
        ))
      )}
    </div>
  );
}
