import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, Download, ExternalLink, Loader2, Play, Plus, Radio, Settings2, Shuffle, Trash2, Tv } from "lucide-react";
import { useNavigate, useParams } from "react-router";

import { Button, IconButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Tabs } from "@/components/ui/Tabs";
import { TextArea } from "@/components/ui/TextInput";
import { Toggle } from "@/components/ui/Toggle";
import { VideoGrid } from "@/components/video/VideoCard";
import { formatCount } from "@/features/discover/ChannelResult";
import { usePlayerStore } from "@/features/player/playerStore";
import { forRandomPlay } from "@/features/radio/watchedFilter";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { ipc, openExternal } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import type { ChannelInfo, Video } from "@/types/youtube";
import styles from "./ChannelPage.module.css";

const PAGE = 60;

type Show = "all" | "unwatched" | "long" | "live";
const SHOW_OPTIONS = [
  { value: "all", label: "すべての動画" },
  { value: "unwatched", label: "未視聴だけ" },
  { value: "long", label: "20 分以上" },
  { value: "live", label: "ライブ・配信アーカイブ" },
] as const;

/** チャンネルのページ。登録していないチャンネルも開ける */
export function ChannelPage() {
  const { id = "" } = useParams();
  const registered = useLibraryStore((s) => s.channels.find((c) => c.id === id) ?? null);
  const version = useLibraryStore((s) => s.version);
  const bump = useLibraryStore((s) => s.bump);
  const { startStation, playNow } = usePlayerStore.getState();

  const [info, setInfo] = useState<ChannelInfo | null>(null);
  const [videos, setVideos] = useState<Video[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** 未登録: アップロード一覧の次ページ / 登録済み: YouTube からさらに取得するときの次ページ */
  const [ytToken, setYtToken] = useState<string | null | undefined>(undefined);
  const [dbMore, setDbMore] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [adding, setAdding] = useState(false);
  const [tab, setTab] = useState<"videos" | "settings">("videos");
  const [show, setShow] = useState<Show>("all");

  // 登録済みならアプリ内の情報、未登録なら YouTube から（1 ユニット）
  useEffect(() => {
    setTab("videos");
    setShow("all");
    setYtToken(undefined);
    setError(null);
    if (registered) {
      setInfo({
        id: registered.id,
        title: registered.title,
        handle: registered.handle,
        thumbnailUrl: registered.thumbnailUrl,
        uploadsPlaylistId: registered.uploadsPlaylistId,
        description: registered.description,
        subscriberCount: null,
      });
      return;
    }
    setInfo(null);
    ipc
      .ytChannelInfo(id)
      .then(setInfo)
      .catch((e) => {
        setError(errorMessage(e));
        setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, registered?.id]);

  const loadRegistered = useCallback(
    async (append: boolean) => {
      const list = await ipc.channelVideos(id, PAGE, append ? videos.length : 0);
      setVideos((prev) => (append ? [...prev, ...list] : list));
      setDbMore(list.length === PAGE);
    },
    [id, videos.length],
  );

  const loadUploads = useCallback(
    async (token?: string) => {
      if (!info?.uploadsPlaylistId) return;
      const r = await ipc.ytPlaylist(info.uploadsPlaylistId, token);
      setVideos((prev) => (token ? [...prev, ...r.videos] : r.videos));
      setYtToken(r.nextPageToken);
    },
    [info?.uploadsPlaylistId],
  );

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const p = registered ? loadRegistered(false) : info ? loadUploads() : null;
    if (!p) return;
    p.catch((e) => alive && setError(errorMessage(e))).finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, registered?.id, info?.uploadsPlaylistId, version]);

  /** 登録済みチャンネル: YouTube から過去の動画をさらに取得して DB に保存 */
  const fetchOlder = async () => {
    setFetching(true);
    try {
      const r = await ipc.channelFetchMore(id, ytToken ?? undefined);
      setYtToken(r.nextPageToken);
      await loadRegistered(false);
      toast.success(r.videos.length ? `${r.videos.length} 件の動画を取得しました` : "これ以上の動画はありません");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setFetching(false);
    }
  };

  const moreUploads = async () => {
    setFetching(true);
    try {
      await loadUploads(ytToken ?? undefined);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setFetching(false);
    }
  };

  const register = async () => {
    setAdding(true);
    try {
      const r = await ipc.channelAdd(id);
      toast.success(`「${r.channel.title}」を登録しました（動画 ${r.videoCount} 件）`);
      bump();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setAdding(false);
    }
  };

  const shown = useMemo(() => {
    switch (show) {
      case "unwatched":
        return videos.filter((v) => v.watchStatus !== "watched" && v.liveStatus !== "upcoming");
      case "long":
        return videos.filter((v) => (v.durationSec ?? 0) >= 1200);
      case "live":
        return videos.filter((v) => v.liveStatus !== "none");
      default:
        return videos;
    }
  }, [videos, show]);
  const playable = shown.filter((v) => v.liveStatus !== "upcoming");

  if (error && !info) {
    return (
      <>
        <BackButton />
        <EmptyState icon={Tv} title="チャンネルを開けませんでした" description={error} />
      </>
    );
  }

  return (
    <>
      <BackButton />
      <header className={styles.header}>
        {info?.thumbnailUrl ? <img className={styles.avatar} src={info.thumbnailUrl} alt="" /> : <div className={styles.avatar}><Tv size={32} /></div>}
        <div className={styles.headText}>
          <h1 className={styles.title}>{info?.title ?? "読み込み中…"}</h1>
          <p className={styles.muted}>
            {[
              info?.handle && `@${info.handle}`,
              info?.subscriberCount != null && `登録者 ${formatCount(info.subscriberCount)}`,
              registered && `アプリ内の動画 ${registered.videoCount}・未視聴 ${registered.unwatchedCount}`,
              registered?.lastCheckedAt && `新着確認 ${formatRelative(registered.lastCheckedAt)}`,
            ]
              .filter(Boolean)
              .join("・")}
          </p>
          {info?.description && <p className={styles.description}>{info.description}</p>}
          <div className={styles.actions}>
            {registered ? (
              <>
                <Button
                  variant="primary"
                  icon={<Radio size={14} />}
                  onClick={() => void startStation({ name: `${registered.title} ラジオ`, config: { source: "channels", channelIds: [id] } })}
                >
                  このチャンネルでラジオ
                </Button>
                <Button disabled icon={<Check size={14} />}>
                  登録済み
                </Button>
              </>
            ) : (
              <Button variant="primary" icon={<Plus size={14} />} loading={adding} disabled={!info} onClick={() => void register()}>
                マイチャンネルに登録
              </Button>
            )}
            <Button icon={<Play size={14} />} disabled={!playable.length} onClick={() => void playNow(playable)}>
              表示中をすべて再生
            </Button>
            <Button icon={<Shuffle size={14} />} disabled={!playable.length} onClick={() => void playNow(forRandomPlay(playable))}>
              シャッフル
            </Button>
            <IconButton
              label="YouTube で開く"
              onClick={() => void openExternal(info?.handle ? `https://www.youtube.com/@${info.handle}` : `https://www.youtube.com/channel/${id}`)}
            >
              <ExternalLink size={16} />
            </IconButton>
          </div>
        </div>
      </header>

      {registered && (
        <Tabs
          label="チャンネル"
          tabs={[
            { value: "videos", label: "動画" },
            { value: "settings", label: "カテゴリー・メモ" },
          ]}
          value={tab}
          onChange={setTab}
        />
      )}

      {tab === "settings" && registered ? (
        <ChannelSettings channelId={id} />
      ) : (
        <>
          <div className={styles.toolbar}>
            <Select label="表示" value={show} options={SHOW_OPTIONS} onChange={setShow} />
            <span className={styles.muted}>{shown.length} 本</span>
            {!registered && <span className={styles.muted}>登録すると新着が自動で届き、ラジオで流せます</span>}
          </div>
          {loading && videos.length === 0 ? (
            <div className={styles.loading}>
              <Loader2 size={20} className={styles.spin} /> 読み込み中…
            </div>
          ) : shown.length === 0 ? (
            <EmptyState compact icon={Tv} title="表示できる動画がありません" />
          ) : (
            <VideoGrid videos={shown} onChanged={() => (registered ? void loadRegistered(false) : undefined)} />
          )}
          <div className={styles.more}>
            {registered && dbMore && <Button onClick={() => void loadRegistered(true)}>もっと見る</Button>}
            {registered && !dbMore && ytToken !== null && (
              <Button icon={<Download size={14} />} loading={fetching} onClick={() => void fetchOlder()}>
                YouTube から過去の動画を取得
              </Button>
            )}
            {!registered && ytToken && (
              <Button loading={fetching} onClick={() => void moreUploads()}>
                もっと見る
              </Button>
            )}
          </div>
        </>
      )}
    </>
  );
}

function BackButton() {
  const navigate = useNavigate();
  return (
    <button type="button" className={styles.back} onClick={() => navigate(-1)}>
      <ArrowLeft size={16} /> 戻る
    </button>
  );
}

/** 登録済みチャンネルの設定（カテゴリー・メモ・ラジオ除外・登録解除） */
function ChannelSettings({ channelId }: { channelId: string }) {
  const navigate = useNavigate();
  const channel = useLibraryStore((s) => s.channels.find((c) => c.id === channelId));
  const categories = useLibraryStore((s) => s.categories);
  const bump = useLibraryStore((s) => s.bump);
  const [note, setNote] = useState(channel?.note ?? "");
  useEffect(() => setNote(channel?.note ?? ""), [channel?.note]);
  if (!channel) return null;

  const patch = async (p: Parameters<typeof ipc.channelUpdate>[1]) => {
    try {
      await ipc.channelUpdate(channel.id, p);
      bump();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const toggleCategory = (cid: number) => {
    const next = channel.categoryIds.includes(cid) ? channel.categoryIds.filter((x) => x !== cid) : [...channel.categoryIds, cid];
    void patch({ categoryIds: next });
  };

  const remove = async () => {
    if (!window.confirm(`「${channel.title}」の登録を解除しますか？\n（視聴状態や履歴は残ります）`)) return;
    try {
      await ipc.channelRemove(channel.id);
      bump();
      toast.info("登録を解除しました");
      navigate("/channels");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className={styles.settings}>
      <section>
        <h3 className={styles.sectionTitle}>カテゴリー</h3>
        <div className={styles.cats}>
          {categories.map((c) => (
            <button key={c.id} type="button" className={styles.cat} aria-pressed={channel.categoryIds.includes(c.id)} onClick={() => toggleCategory(c.id)}>
              {c.name}
            </button>
          ))}
          {categories.length === 0 && (
            <p className={styles.muted}>
              <Settings2 size={13} /> マイチャンネル画面の「カテゴリー」から作成できます
            </p>
          )}
        </div>
      </section>
      <section>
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
          <p className={styles.muted}>このチャンネルだけのラジオでは流れます</p>
        </div>
        <Toggle label="ラジオから除外" checked={channel.excludeFromRadio} onChange={(v) => void patch({ excludeFromRadio: v })} />
      </section>
      <section className={styles.danger}>
        <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => void remove()}>
          登録を解除
        </Button>
      </section>
    </div>
  );
}
