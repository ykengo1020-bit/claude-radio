import { useCallback, useEffect, useState } from "react";
import { Bot, Clock, Heart, History, KeyRound, Loader2, Play, PlayCircle, Radio, Sparkles, Tv } from "lucide-react";
import { useNavigate } from "react-router";

import { PageHeader, Section } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { VideoCard, VideoShelf } from "@/components/video/VideoCard";
import { recommendForMe, type RecommendationResult } from "@/features/ai-director/aiHelpers";
import { usePlayerStore } from "@/features/player/playerStore";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { ipc } from "@/lib/ipc";
import { useApiKeyStore } from "@/stores/apiKeyStore";
import { useLibraryStore } from "@/stores/libraryStore";
import type { HomeFeed, Video } from "@/types/youtube";
import styles from "./HomePage.module.css";

function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 5) return "こんばんは";
  if (h < 11) return "おはようございます";
  if (h < 18) return "こんにちは";
  return "こんばんは";
}

/** AI のおすすめはクォータを使うので、アプリを開いている間は結果を使い回す */
let aiCache: (RecommendationResult & { at: number }) | null = null;

export function HomePage() {
  const navigate = useNavigate();
  const hasYoutube = useApiKeyStore((s) => s.statuses.youtube?.configured ?? false);
  const keysLoaded = useApiKeyStore((s) => s.loaded);
  const channels = useLibraryStore((s) => s.channels);
  const version = useLibraryStore((s) => s.version);
  const currentId = usePlayerStore((s) => s.current?.id);
  const startStation = usePlayerStore((s) => s.startStation);
  const [feed, setFeed] = useState<HomeFeed | null>(null);

  const load = useCallback(() => {
    ipc.homeFeed().then(setFeed).catch(() => setFeed(null));
  }, []);
  useEffect(load, [load, version, currentId]);

  const radioPresets = [
    ...(channels.length ? [{ name: "登録チャンネル ラジオ", config: { source: "all_channels" as const } }] : []),
    { name: "作業用 BGM", config: { source: "ai" as const, prompt: "作業や勉強に集中できる、落ち着いた BGM や lofi" } },
    { name: "雑談ラジオ", config: { source: "ai" as const, prompt: "聞き流せる雑談配信やトーク番組" } },
    { name: "ゲーム実況", config: { source: "ai" as const, prompt: "長めのゲーム実況" } },
  ];

  return (
    <>
      <PageHeader title={greeting()} subtitle="今日は何を流しますか？" />

      {keysLoaded && !hasYoutube && (
        <div className={styles.setup}>
          <div className={styles.setupIcon}>
            <KeyRound size={18} />
          </div>
          <div className={styles.setupText}>
            <p className={styles.setupTitle}>はじめに YouTube API キーを設定しましょう</p>
            <p className={styles.setupDescription}>検索・おすすめ・チャンネル登録に使います</p>
          </div>
          <Button variant="primary" onClick={() => navigate("/settings")}>
            設定を開く
          </Button>
        </div>
      )}

      <div className={styles.quick}>
        {radioPresets.map((p) => (
          <button key={p.name} type="button" className={styles.quickItem} onClick={() => void startStation(p)}>
            <span className={styles.quickIcon}>
              <Radio size={16} />
            </span>
            <span>{p.name}</span>
          </button>
        ))}
      </div>

      <Section title="続きから再生" description="途中まで聴いた動画">
        {feed?.continueWatching.length ? (
          <VideoShelf videos={feed.continueWatching} onChanged={load} />
        ) : (
          <EmptyState compact icon={Clock} title="視聴途中の動画はありません" />
        )}
      </Section>

      <Section title="登録チャンネルの新着">
        {feed?.newFromChannels.length ? (
          <VideoShelf videos={feed.newFromChannels} onChanged={load} />
        ) : (
          <EmptyState
            compact
            icon={Tv}
            title="まだチャンネルが登録されていません"
            action={<Button onClick={() => navigate("/channels")}>チャンネルを追加</Button>}
          />
        )}
      </Section>

      <AiRecommendations enabled={hasYoutube} recent={feed?.recent ?? []} />

      <Section title="未視聴の動画" actions={feed?.unwatched.length ? <Button size="sm" variant="ghost" onClick={() => navigate("/watch")}>すべて見る</Button> : undefined}>
        {feed?.unwatched.length ? (
          <VideoShelf videos={feed.unwatched} onChanged={load} />
        ) : (
          <EmptyState compact icon={PlayCircle} title="未視聴の動画はありません" />
        )}
      </Section>

      <Section title="最近再生した動画">
        {feed?.recent.length ? <VideoShelf videos={feed.recent} onChanged={load} /> : <EmptyState compact icon={History} title="再生履歴はまだありません" />}
      </Section>

      {feed?.favorites.length ? (
        <Section title="お気に入り">
          <VideoShelf videos={feed.favorites} onChanged={load} />
        </Section>
      ) : (
        <Section title="お気に入り">
          <EmptyState compact icon={Heart} title="お気に入りはまだありません" description="動画のメニューから追加できます" />
        </Section>
      )}
    </>
  );
}

function AiRecommendations({ enabled }: { enabled: boolean; recent: Video[] }) {
  const navigate = useNavigate();
  const startStation = usePlayerStore((s) => s.startStation);
  const [state, setState] = useState(aiCache);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await recommendForMe(12);
      if (!r.items.length) {
        setError("おすすめできる動画が見つかりませんでした。チャンネルを登録するか、AI ディレクターの設定（接続テスト）を確認してください");
        return;
      }
      aiCache = { ...r, at: Date.now() };
      setState(aiCache);
      if (r.fallback) setError("AI に選んでもらえなかったので、マイチャンネルの未視聴から並べています");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Section
      title="AI のおすすめ"
      description={
        state?.theme
          ? `${state.theme}（${formatRelative(new Date(state.at).toISOString())}に選びました）`
          : "あなたの視聴傾向・時間帯・覚えた好みから、AI ディレクターが理由つきで選びます"
      }
      actions={
        state ? (
          <div className={styles.actions}>
            <Button size="sm" variant="ghost" loading={loading} onClick={() => void run()}>
              選び直す
            </Button>
            <Button size="sm" icon={<Play size={13} />} onClick={() => void usePlayerStore.getState().playNow(state.items.map((i) => i.video), "ai")}>
              すべて再生
            </Button>
            <Button
              size="sm"
              icon={<Radio size={13} />}
              onClick={() => void startStation({ name: state.theme ? `AI: ${state.theme}` : "AI のおすすめラジオ", config: { source: "ai", prompt: state.theme ?? state.queries.join("、") } })}
            >
              この雰囲気でラジオ
            </Button>
          </div>
        ) : undefined
      }
    >
      {error && state && <p className={styles.note}>{error}</p>}
      {state?.items.length ? (
        <div className={styles.recShelf}>
          {state.items.map((i) => (
            <div key={i.video.id} className={styles.recItem}>
              <VideoCard video={i.video} meta={i.reason ? `💡 ${i.reason}` : undefined} />
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          compact
          icon={Sparkles}
          title={error ?? "あなた向けの動画を AI に選んでもらえます"}
          action={
            loading ? (
              <Button disabled icon={<Loader2 size={14} className={styles.spin} />}>
                考えています…
              </Button>
            ) : enabled ? (
              <div className={styles.actions}>
                <Button icon={<Sparkles size={14} />} onClick={() => void run()}>
                  おすすめを選んでもらう
                </Button>
                <Button variant="ghost" icon={<Bot size={14} />} onClick={() => navigate("/ai")}>
                  相談する
                </Button>
              </div>
            ) : undefined
          }
        />
      )}
    </Section>
  );
}
