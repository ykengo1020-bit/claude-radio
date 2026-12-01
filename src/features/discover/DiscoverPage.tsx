import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { KeyRound, Link2, Loader2, Play, Radio, Search, Sparkles, TrendingUp } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router";

import { PageHeader, Section } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Tabs } from "@/components/ui/Tabs";
import { TextInput } from "@/components/ui/TextInput";
import { VideoCard, VideoGrid } from "@/components/video/VideoCard";
import { suggestQueries } from "@/features/ai-director/aiHelpers";
import { usePlayerStore } from "@/features/player/playerStore";
import { GENRES } from "@/features/radio/stationEngine";
import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { useApiKeyStore } from "@/stores/apiKeyStore";
import { useSettingsStore } from "@/stores/settingsStore";
import type { ChannelInfo, PlaylistInfo, SearchKind, SearchOptions, Video } from "@/types/youtube";
import { ChannelResult } from "./ChannelResult";
import { PlaylistResult, PlaylistView } from "./PlaylistView";
import styles from "./DiscoverPage.module.css";

type Mode = SearchKind | "ai";

const TABS = [
  { value: "video", label: "動画" },
  { value: "live", label: "ライブ配信" },
  { value: "channel", label: "チャンネル" },
  { value: "playlist", label: "プレイリスト" },
  { value: "ai", label: "AI に聞く" },
] as const;

const DURATION_OPTIONS = [
  { value: "any", label: "長さ: 指定なし" },
  { value: "short", label: "4 分未満" },
  { value: "medium", label: "4〜20 分" },
  { value: "long", label: "20 分以上" },
] as const;

const ORDER_OPTIONS = [
  { value: "relevance", label: "関連度順" },
  { value: "date", label: "新しい順" },
  { value: "viewCount", label: "再生回数順" },
] as const;

const AI_EXAMPLES = ["Minecraft の雑談配信", "東方アレンジ 作業用", "30 分以上のゲーム実況", "落ち着いたラジオ番組"];

interface Results {
  videos: Video[];
  channels: ChannelInfo[];
  playlists: PlaylistInfo[];
  nextPageToken: string | null;
  aiQueries?: string[];
}

const EMPTY: Results = { videos: [], channels: [], playlists: [], nextPageToken: null };

/** 他の画面に移って戻ってきても検索結果を残すための保存場所（アプリを開いている間だけ） */
const memory: {
  input: string;
  query: string;
  mode: Mode;
  results: Results;
  urlVideo: { video: Video; playlistId: string | null } | null;
  urlChannel: { channel: ChannelInfo; registered: boolean } | null;
  openPlaylist: string | null;
} = { input: "", query: "", mode: "video", results: EMPTY, urlVideo: null, urlChannel: null, openPlaylist: null };

export function DiscoverPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const hasKey = useApiKeyStore((s) => s.statuses.youtube?.configured ?? false);
  const keysLoaded = useApiKeyStore((s) => s.loaded);
  const startStation = usePlayerStore((s) => s.startStation);

  const [input, setInput] = useState(params.get("q") ?? memory.input);
  const [query, setQuery] = useState(params.get("q") ?? memory.query);
  const [mode, setMode] = useState<Mode>(memory.mode);
  const [duration, setDuration] = useState<NonNullable<SearchOptions["duration"]>>("any");
  const [order, setOrder] = useState<NonNullable<SearchOptions["order"]>>("relevance");
  const [results, setResults] = useState<Results>(memory.results);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [urlVideo, setUrlVideo] = useState(memory.urlVideo);
  const [urlChannel, setUrlChannel] = useState(memory.urlChannel);
  const [openPlaylist, setOpenPlaylist] = useState(memory.openPlaylist);

  useEffect(() => {
    Object.assign(memory, { input, query, mode, results, urlVideo, urlChannel, openPlaylist });
  }, [input, query, mode, results, urlVideo, urlChannel, openPlaylist]);
  const [quota, setQuota] = useState<{ usedToday: number; dailyLimit: number } | null>(null);

  const refreshQuota = () => void ipc.ytQuota().then(setQuota).catch(() => {});
  useEffect(refreshQuota, []);

  const runSearch = useCallback(
    async (q: string, m: Mode, more = false) => {
      if (!q.trim()) return;
      setLoading(true);
      setError(null);
      try {
        if (m === "ai") {
          const queries = (await suggestQueries(q, [])) ?? [q];
          const all = await Promise.all(queries.slice(0, 2).map((x) => ipc.ytSearch(x, { kind: "video", maxResults: 12 })));
          const skipWatched = useSettingsStore.getState().settings.excludeWatchedInRandom;
          const videos = [...new Map(all.flatMap((r) => r.videos).map((v) => [v.id, v])).values()].filter(
            (v) => !(skipWatched && v.watchStatus === "watched"),
          );
          setResults({ ...EMPTY, videos, aiQueries: queries.slice(0, 2) });
        } else {
          const r = await ipc.ytSearch(q, {
            kind: m,
            duration: m === "video" ? duration : undefined,
            order,
            pageToken: more ? (results.nextPageToken ?? undefined) : undefined,
            maxResults: 24,
          });
          setResults((prev) =>
            more
              ? { ...r, videos: [...prev.videos, ...r.videos], channels: [...prev.channels, ...r.channels], playlists: [...prev.playlists, ...r.playlists] }
              : r,
          );
        }
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setLoading(false);
        refreshQuota();
      }
    },
    [duration, order, results.nextPageToken],
  );

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if (!text) {
      setQuery("");
      setResults(EMPTY);
      setUrlVideo(null);
      setUrlChannel(null);
      setOpenPlaylist(null);
      return;
    }
    setUrlVideo(null);
    setUrlChannel(null);
    setOpenPlaylist(null);
    if (mode === "ai") {
      setQuery(text);
      setParams({ q: text });
      return void runSearch(text, "ai");
    }
    setLoading(true);
    try {
      // URL・ID・@ハンドルならそれを直接開く
      const r = await ipc.ytResolve(text);
      if (r.kind === "video") {
        setUrlVideo({ video: r.video, playlistId: r.playlistId });
        setResults(EMPTY);
        setQuery("");
      } else if (r.kind === "playlist") {
        setOpenPlaylist(r.info.id);
        setQuery("");
      } else if (r.kind === "channel") {
        setUrlChannel(r);
        setResults(EMPTY);
        setQuery("");
      } else {
        setQuery(r.query);
        setParams({ q: r.query });
        await runSearch(r.query, mode);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
      refreshQuota();
    }
  };

  // タブ・条件を変えたら検索し直す（戻ってきたときは保存した結果をそのまま使う）
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      if (memory.results !== EMPTY && memory.query === query) return;
    }
    if (query) void runSearch(query, mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, duration, order]);

  if (keysLoaded && !hasKey) {
    return (
      <>
        <PageHeader title="見つける" />
        <EmptyState
          icon={KeyRound}
          title="YouTube API キーを設定してください"
          description="検索やおすすめの表示には YouTube Data API キーが必要です。"
          action={
            <Button variant="primary" onClick={() => navigate("/settings")}>
              設定を開く
            </Button>
          }
        />
      </>
    );
  }

  const showHome = !query && !urlVideo && !urlChannel && !openPlaylist;

  return (
    <>
      <PageHeader title="見つける" subtitle="YouTube から番組を探します。URL を貼り付けてもOK" />

      <form className={styles.searchRow} onSubmit={submit}>
        <TextInput
          large
          icon={mode === "ai" ? <Sparkles size={18} /> : /^https?:|^@|youtu/.test(input) ? <Link2 size={18} /> : <Search size={18} />}
          placeholder={mode === "ai" ? "どんな番組を聴きたいか話しかけてください" : "動画・チャンネルを検索、または YouTube の URL を貼り付け"}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-label="検索"
        />
        <Button type="submit" variant="primary" loading={loading} disabled={!input.trim() && !query}>
          {mode === "ai" ? "AI に探してもらう" : "検索"}
        </Button>
      </form>

      <div className={styles.tabsRow}>
        <Tabs label="検索の種類" tabs={TABS} value={mode} onChange={setMode} />
        {mode === "video" && (
          <div className={styles.filters}>
            <Select label="長さ" value={duration} options={DURATION_OPTIONS} onChange={setDuration} />
            <Select label="並び順" value={order} options={ORDER_OPTIONS} onChange={setOrder} />
          </div>
        )}
      </div>
      {quota && (
        <p className={styles.quota}>
          検索 1 回で 100 ユニット使います（今日 {quota.usedToday.toLocaleString()} / {quota.dailyLimit.toLocaleString()}）。同じ検索は 6 時間キャッシュされます。
        </p>
      )}

      {error && <p className={styles.error}>{error}</p>}

      {urlVideo && (
        <Section title="URL の動画">
          <div className={styles.urlVideo}>
            <div className={styles.urlCard}>
              <VideoCard video={urlVideo.video} />
            </div>
            <div className={styles.urlActions}>
              <Button variant="primary" icon={<Play size={14} />} onClick={() => void usePlayerStore.getState().playNow([urlVideo.video])}>
                今すぐ再生
              </Button>
              <Button onClick={() => void usePlayerStore.getState().enqueue([urlVideo.video], "next")}>次に再生</Button>
              <Button onClick={() => void usePlayerStore.getState().enqueue([urlVideo.video], "end")}>キューに追加</Button>
              {urlVideo.playlistId && <Button onClick={() => setOpenPlaylist(urlVideo.playlistId)}>プレイリストを開く</Button>}
            </div>
          </div>
        </Section>
      )}

      {urlChannel && (
        <Section title="チャンネル">
          <ChannelResult channel={urlChannel.channel} registered={urlChannel.registered} expanded />
        </Section>
      )}

      {openPlaylist && <PlaylistView playlistId={openPlaylist} onClose={() => setOpenPlaylist(null)} />}

      {query && !openPlaylist && (
        <Section
          title={mode === "ai" ? `「${query}」に合いそうな動画` : `「${query}」の検索結果`}
          description={results.aiQueries ? `AI が考えた検索語: ${results.aiQueries.join("、")}` : undefined}
          actions={
            mode === "ai" || mode === "video" ? (
              <Button
                icon={<Radio size={14} />}
                onClick={() =>
                  void startStation(
                    mode === "ai"
                      ? { name: `AI: ${query}`, config: { source: "ai", prompt: query } }
                      : { name: `検索: ${query}`, config: { source: "search", query } },
                  )
                }
              >
                このテーマでラジオを流す
              </Button>
            ) : undefined
          }
        >
          {loading && results.videos.length + results.channels.length + results.playlists.length === 0 ? (
            <div className={styles.loading}>
              <Loader2 size={20} className={styles.spin} /> 探しています…
            </div>
          ) : (
            <>
              {(mode === "video" || mode === "live" || mode === "ai") &&
                (results.videos.length ? <VideoGrid videos={results.videos} /> : !loading && <p className={styles.muted}>見つかりませんでした</p>)}
              {mode === "channel" && (
                <div className={styles.list}>
                  {results.channels.map((c) => (
                    <ChannelResult key={c.id} channel={c} />
                  ))}
                </div>
              )}
              {mode === "playlist" && (
                <div className={styles.list}>
                  {results.playlists.map((p) => (
                    <PlaylistResult key={p.id} playlist={p} onOpen={() => setOpenPlaylist(p.id)} />
                  ))}
                </div>
              )}
              {results.nextPageToken && mode !== "ai" && (
                <div className={styles.more}>
                  <Button loading={loading} onClick={() => void runSearch(query, mode, true)}>
                    もっと見る（100 ユニット）
                  </Button>
                </div>
              )}
            </>
          )}
        </Section>
      )}

      {showHome && mode === "ai" && (
        <EmptyState
          icon={Sparkles}
          title="AI に番組を探してもらう"
          description={
            <span className={styles.examples}>
              {AI_EXAMPLES.map((x) => (
                <button
                  key={x}
                  type="button"
                  className={styles.example}
                  onClick={() => {
                    setInput(x);
                    setQuery(x);
                    void runSearch(x, "ai");
                  }}
                >
                  {x}
                </button>
              ))}
            </span>
          }
        />
      )}

      {showHome && mode !== "ai" && <Recommendations />}
    </>
  );
}

/** 何も検索していないときのおすすめ（急上昇は 1 回 1 ユニット） */
function Recommendations() {
  const [genre, setGenre] = useState<string | null>(null);
  const [videos, setVideos] = useState<Video[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const startStation = usePlayerStore((s) => s.startStation);

  useEffect(() => {
    let alive = true;
    setVideos(null);
    setError(null);
    ipc
      .ytChart(genre ?? undefined, 24)
      .then((v) => alive && setVideos(v.filter((x) => !x.isShort)))
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [genre]);

  const g = GENRES.find((x) => x.id === genre);

  return (
    <Section
      title={g ? `${g.label}の急上昇` : "日本の急上昇"}
      description="YouTube の急上昇から選んでいます"
      actions={
        g ? (
          <Button icon={<Radio size={14} />} onClick={() => void startStation({ name: `${g.label}ラジオ`, config: { source: "genre", genreId: g.id } })}>
            {g.label}ラジオを流す
          </Button>
        ) : undefined
      }
    >
      <div className={styles.chips}>
        <button type="button" className={styles.chip} aria-pressed={genre == null} onClick={() => setGenre(null)}>
          <TrendingUp size={13} /> すべて
        </button>
        {GENRES.map((x) => (
          <button key={x.id} type="button" className={styles.chip} aria-pressed={genre === x.id} onClick={() => setGenre(x.id)}>
            {x.label}
          </button>
        ))}
      </div>
      {error && <p className={styles.error}>{error}</p>}
      {!videos && !error && (
        <div className={styles.loading}>
          <Loader2 size={20} className={styles.spin} /> 読み込み中…
        </div>
      )}
      {videos && (videos.length ? <VideoGrid videos={videos} /> : <p className={styles.muted}>このジャンルの急上昇はありません</p>)}
    </Section>
  );
}
