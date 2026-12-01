import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download, ExternalLink, Radio, Trash2, Tv, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/Button";
import { TextArea } from "@/components/ui/TextInput";
import { Toggle } from "@/components/ui/Toggle";
import { VideoRow } from "@/components/video/VideoRow";
import { usePlayerStore } from "@/features/player/playerStore";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { ipc, openExternal } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import type { Channel, Video } from "@/types/youtube";
import styles from "./ChannelDetail.module.css";

/** チャンネルの詳細（右から出るパネル） */
export function ChannelDetail({ channel, onClose }: { channel: Channel | null; onClose: () => void }) {
  const categories = useLibraryStore((s) => s.categories);
  const bump = useLibraryStore((s) => s.bump);
  const [note, setNote] = useState("");
  const [videos, setVideos] = useState<Video[]>([]);
  const [nextToken, setNextToken] = useState<string | null | undefined>(undefined);
  const [fetching, setFetching] = useState(false);

  const loadVideos = (id: string) => ipc.channelVideos(id, 100).then(setVideos).catch(() => setVideos([]));

  useEffect(() => {
    if (!channel) return;
    setNote(channel.note);
    setNextToken(undefined);
    void loadVideos(channel.id);
  }, [channel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!channel) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [channel, onClose]);

  if (!channel) return null;

  const patch = async (p: Parameters<typeof ipc.channelUpdate>[1]) => {
    try {
      await ipc.channelUpdate(channel.id, p);
      bump();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const fetchMore = async () => {
    setFetching(true);
    try {
      const r = await ipc.channelFetchMore(channel.id, nextToken ?? undefined);
      setNextToken(r.nextPageToken);
      await loadVideos(channel.id);
      bump();
      toast.success(`${r.videos.length} 件の動画を取得しました`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setFetching(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`「${channel.title}」の登録を解除しますか？\n（視聴状態や履歴は残ります）`)) return;
    try {
      await ipc.channelRemove(channel.id);
      bump();
      onClose();
      toast.info("登録を解除しました");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const toggleCategory = (id: number) => {
    const next = channel.categoryIds.includes(id) ? channel.categoryIds.filter((x) => x !== id) : [...channel.categoryIds, id];
    void patch({ categoryIds: next });
  };

  return createPortal(
    <div className={styles.backdrop} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className={styles.panel} aria-label={channel.title}>
        <header className={styles.header}>
          {channel.thumbnailUrl ? <img className={styles.avatar} src={channel.thumbnailUrl} alt="" /> : <div className={styles.avatar}><Tv size={22} /></div>}
          <div className={styles.headText}>
            <h2 className={styles.title}>{channel.title}</h2>
            <p className={styles.muted}>
              {[channel.handle && `@${channel.handle}`, `動画 ${channel.videoCount}`, `未視聴 ${channel.unwatchedCount}`, channel.lastCheckedAt && `確認 ${formatRelative(channel.lastCheckedAt)}`]
                .filter(Boolean)
                .join("・")}
            </p>
          </div>
          <IconButton label="閉じる" onClick={onClose}>
            <X size={16} />
          </IconButton>
        </header>

        <div className={styles.body}>
          <div className={styles.actions}>
            <Button
              variant="primary"
              icon={<Radio size={14} />}
              onClick={() => void usePlayerStore.getState().startStation({ name: `${channel.title} ラジオ`, config: { source: "channels", channelIds: [channel.id] } })}
            >
              このチャンネルでラジオ
            </Button>
            <Button icon={<Download size={14} />} loading={fetching} disabled={nextToken === null} onClick={() => void fetchMore()}>
              {nextToken === null ? "すべて取得済み" : "過去の動画を取得"}
            </Button>
            <IconButton label="YouTube で開く" onClick={() => void openExternal(channel.url)}>
              <ExternalLink size={16} />
            </IconButton>
          </div>

          <section className={styles.section}>
            <h3 className={styles.sectionTitle}>カテゴリー</h3>
            <div className={styles.cats}>
              {categories.map((c) => (
                <button key={c.id} type="button" className={styles.cat} aria-pressed={channel.categoryIds.includes(c.id)} onClick={() => toggleCategory(c.id)}>
                  {c.name}
                </button>
              ))}
              {categories.length === 0 && <p className={styles.muted}>「カテゴリー」ボタンから作成できます</p>}
            </div>
          </section>

          <section className={styles.section}>
            <h3 className={styles.sectionTitle}>メモ</h3>
            <TextArea
              value={note}
              placeholder="このチャンネルについてのメモ"
              maxLength={2000}
              onChange={(e) => setNote(e.target.value)}
              onBlur={() => note !== channel.note && void patch({ note })}
            />
          </section>

          <section className={styles.toggleRow}>
            <div>
              <p className={styles.sectionTitle}>「登録チャンネル すべて」のラジオから除外</p>
              <p className={styles.muted}>このチャンネルを個別に選んだラジオでは流れます</p>
            </div>
            <Toggle label="ラジオから除外" checked={channel.excludeFromRadio} onChange={(v) => void patch({ excludeFromRadio: v })} />
          </section>

          <section className={styles.section}>
            <h3 className={styles.sectionTitle}>動画（新しい順）</h3>
            {videos.map((v) => (
              <VideoRow key={v.id} video={v} compact onChanged={() => void loadVideos(channel.id)} />
            ))}
            {videos.length === 0 && <p className={styles.muted}>まだ動画を取得していません</p>}
          </section>

          <div className={styles.danger}>
            <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => void remove()}>
              登録を解除
            </Button>
          </div>
        </div>
      </aside>
    </div>,
    document.body,
  );
}
