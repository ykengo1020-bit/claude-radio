import { useEffect, useState } from "react";
import { Check, Plus, Radio, Tv } from "lucide-react";
import { useNavigate } from "react-router";

import { Button } from "@/components/ui/Button";
import { VideoShelf } from "@/components/video/VideoCard";
import { usePlayerStore } from "@/features/player/playerStore";
import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import type { ChannelInfo, Video } from "@/types/youtube";
import styles from "./results.module.css";

/** 検索結果・URL から開いたチャンネル。ここから登録できる */
export function ChannelResult({ channel, registered, expanded }: { channel: ChannelInfo; registered?: boolean; expanded?: boolean }) {
  const navigate = useNavigate();
  const isRegistered = useLibraryStore((s) => s.channels.some((c) => c.id === channel.id)) || registered;
  const bump = useLibraryStore((s) => s.bump);
  const [busy, setBusy] = useState(false);
  const [videos, setVideos] = useState<Video[] | null>(null);

  useEffect(() => {
    if (!expanded || !channel.uploadsPlaylistId) return;
    ipc
      .ytPlaylist(channel.uploadsPlaylistId)
      .then((r) => setVideos(r.videos))
      .catch(() => setVideos([]));
  }, [expanded, channel.uploadsPlaylistId]);

  const add = async () => {
    setBusy(true);
    try {
      const r = await ipc.channelAdd(channel.id);
      bump();
      toast.success(`「${r.channel.title}」を登録しました（動画 ${r.videoCount} 件）`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.channel}>
      <div className={styles.channelHead}>
        {channel.thumbnailUrl ? <img className={styles.avatar} src={channel.thumbnailUrl} alt="" /> : <div className={styles.avatar}><Tv size={20} /></div>}
        <div className={styles.channelText}>
          <p className={styles.channelTitle}>
            <button type="button" className={styles.titleLink} onClick={() => navigate(`/channel/${channel.id}`)}>
              {channel.title}
            </button>
          </p>
          <p className={styles.muted}>
            {[channel.handle && `@${channel.handle}`, channel.subscriberCount != null && `登録者 ${formatCount(channel.subscriberCount)}`]
              .filter(Boolean)
              .join("・")}
          </p>
          {channel.description && <p className={styles.description}>{channel.description}</p>}
        </div>
        <div className={styles.channelActions}>
          <Button onClick={() => navigate(`/channel/${channel.id}`)}>動画を見る</Button>
          {isRegistered ? (
            <>
              <Button disabled icon={<Check size={14} />}>
                登録済み
              </Button>
              <Button
                icon={<Radio size={14} />}
                onClick={() => void usePlayerStore.getState().startStation({ name: `${channel.title} ラジオ`, config: { source: "channels", channelIds: [channel.id] } })}
              >
                ラジオ
              </Button>
            </>
          ) : (
            <Button variant="primary" icon={<Plus size={14} />} loading={busy} onClick={() => void add()}>
              マイチャンネルに登録
            </Button>
          )}
        </div>
      </div>
      {expanded && videos && videos.length > 0 && (
        <div className={styles.channelVideos}>
          <VideoShelf videos={videos} />
        </div>
      )}
    </div>
  );
}

export function formatCount(n: number): string {
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}億人`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(n >= 1e5 ? 0 : 1)}万人`;
  return `${n.toLocaleString()}人`;
}
