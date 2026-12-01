import { useEffect, useState } from "react";
import { ListPlus, ListVideo, Play, Save, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/Button";
import { VideoRow } from "@/components/video/VideoRow";
import { usePlayerStore } from "@/features/player/playerStore";
import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import type { PlaylistInfo, Video } from "@/types/youtube";
import styles from "./results.module.css";

export function PlaylistResult({ playlist, onOpen }: { playlist: PlaylistInfo; onOpen: () => void }) {
  return (
    <button type="button" className={styles.playlist} onClick={onOpen}>
      {playlist.thumbnailUrl ? <img src={playlist.thumbnailUrl} alt="" className={styles.playlistThumb} /> : <div className={styles.playlistThumb}><ListVideo size={20} /></div>}
      <div className={styles.channelText}>
        <p className={styles.channelTitle}>{playlist.title}</p>
        <p className={styles.muted}>{playlist.channelTitle}</p>
      </div>
    </button>
  );
}

/** YouTube のプレイリストの中身。まとめて再生・ライブラリへ保存できる */
export function PlaylistView({ playlistId, onClose }: { playlistId: string; onClose: () => void }) {
  const [info, setInfo] = useState<PlaylistInfo | null>(null);
  const [videos, setVideos] = useState<Video[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const bump = useLibraryStore((s) => s.bump);
  const { playNow, enqueue } = usePlayerStore.getState();

  const load = async (token?: string) => {
    setLoading(true);
    try {
      const r = await ipc.ytPlaylist(playlistId, token);
      if (r.info) setInfo(r.info);
      setVideos((prev) => (token ? [...prev, ...r.videos] : r.videos));
      setNext(r.nextPageToken);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlistId]);

  const save = async () => {
    setSaving(true);
    try {
      await ipc.playlistImport(playlistId);
      bump();
      toast.success("ライブラリに保存しました");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const playable = videos.filter((v) => v.liveStatus !== "upcoming");

  return (
    <section className={styles.playlistView}>
      <header className={styles.playlistHeader}>
        <div className={styles.channelText}>
          <p className={styles.muted}>プレイリスト</p>
          <h2 className={styles.playlistTitle}>{info?.title ?? "読み込み中…"}</h2>
          <p className={styles.muted}>
            {info?.channelTitle}
            {info?.itemCount != null && `・${info.itemCount} 本`}
          </p>
        </div>
        <Button variant="primary" icon={<Play size={14} />} disabled={!playable.length} onClick={() => void playNow(playable)}>
          すべて再生
        </Button>
        <Button icon={<ListPlus size={14} />} disabled={!playable.length} onClick={() => void enqueue(playable, "end")}>
          キューに追加
        </Button>
        <Button icon={<Save size={14} />} loading={saving} onClick={() => void save()}>
          ライブラリに保存
        </Button>
        <IconButton label="閉じる" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>
      <div>
        {videos.map((v, i) => (
          <VideoRow key={`${v.id}-${i}`} video={v} leading={<span className={styles.index}>{i + 1}</span>} />
        ))}
      </div>
      {next && (
        <div className={styles.moreRow}>
          <Button loading={loading} onClick={() => void load(next)}>
            続きを読み込む
          </Button>
        </div>
      )}
    </section>
  );
}
