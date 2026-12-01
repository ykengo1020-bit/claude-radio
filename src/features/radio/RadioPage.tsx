import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Bot, Layers, Pencil, Play, Plus, Radio, Shuffle, Square, Trash2, Tv } from "lucide-react";
import { useNavigate } from "react-router";

import { PageHeader, Section } from "@/components/layout/PageHeader";
import { Button, IconButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { TextInput } from "@/components/ui/TextInput";
import { usePlayerStore } from "@/features/player/playerStore";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { ipc } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import type { Station, StationConfig } from "@/types/youtube";
import { StationEditor } from "./StationEditor";
import { describeStation, GENRES } from "./stationEngine";
import styles from "./RadioPage.module.css";

const AI_PRESETS = [
  "作業や勉強に集中できる落ち着いた BGM",
  "眠る前に聴けるゆったりした音楽",
  "聞き流せる雑談配信",
  "テンションが上がるゲーム BGM",
  "東方アレンジ",
  "最新の技術ニュース解説",
];

export function RadioPage() {
  const navigate = useNavigate();
  const channels = useLibraryStore((s) => s.channels);
  const categories = useLibraryStore((s) => s.categories);
  const station = usePlayerStore((s) => s.station);
  const refilling = usePlayerStore((s) => s.refilling);
  const { startStation, stopStation } = usePlayerStore.getState();
  const [stations, setStations] = useState<Station[]>([]);
  const [prompt, setPrompt] = useState("");
  const [editing, setEditing] = useState<Station | "new" | null>(null);

  const load = useCallback(() => {
    ipc.stationList().then(setStations).catch((e) => toast.error(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  const play = (name: string, config: StationConfig, id?: number) => void startStation({ id, name, config });

  const playAi = (e?: FormEvent, text = prompt) => {
    e?.preventDefault();
    if (!text.trim()) return;
    play(`AI: ${text.trim()}`, { source: "ai", prompt: text.trim() });
  };

  const remove = async (s: Station) => {
    if (!window.confirm(`ラジオ局「${s.name}」を削除しますか？`)) return;
    try {
      await ipc.stationDelete(s.id);
      load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <>
      <PageHeader title="ラジオ" subtitle="条件を決めて、あとは流しっぱなしに。キューが少なくなると自動で次を選びます" />

      {station && (
        <div className={styles.now}>
          <Radio size={16} />
          <div className={styles.nowText}>
            <p className={styles.nowTitle}>{station.name}</p>
            <p className={styles.muted}>{refilling ? "選曲中…" : describeStation(station.config)}</p>
          </div>
          <Button icon={<Square size={13} />} onClick={stopStation}>
            ラジオを止める
          </Button>
        </div>
      )}

      <Section title="AI 選局" description="気分や聴きたいものを伝えると、AI ディレクターが選曲し続けます">
        <form className={styles.aiRow} onSubmit={playAi}>
          <TextInput icon={<Bot size={16} />} placeholder="例: 雨の日に合う落ち着いた音楽" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          <Button type="submit" variant="primary" icon={<Play size={14} />} disabled={!prompt.trim()}>
            流す
          </Button>
        </form>
        <div className={styles.chips}>
          {AI_PRESETS.map((p) => (
            <button key={p} type="button" className={styles.chip} onClick={() => playAi(undefined, p)}>
              {p}
            </button>
          ))}
        </div>
      </Section>

      <Section title="マイチャンネルから">
        {channels.length === 0 ? (
          <EmptyState
            compact
            icon={Tv}
            title="登録チャンネルがありません"
            description="チャンネルを登録すると、YouTube のクォータをほぼ使わずにラジオを流せます"
            action={<Button onClick={() => navigate("/channels")}>チャンネルを追加</Button>}
          />
        ) : (
          <div className={styles.grid}>
            <StationCard
              icon={<Tv size={20} />}
              title="登録チャンネル すべて"
              description={`${channels.length} チャンネル・未視聴を優先`}
              onPlay={() => play("登録チャンネル ラジオ", { source: "all_channels" })}
            />
            {categories
              .filter((c) => c.channelCount > 0)
              .map((c) => (
                <StationCard
                  key={c.id}
                  icon={<Layers size={20} />}
                  title={c.name}
                  description={`${c.channelCount} チャンネル`}
                  onPlay={() => play(`${c.name} ラジオ`, { source: "category", categoryIds: [c.id] })}
                />
              ))}
          </div>
        )}
      </Section>

      <Section title="ジャンル" description="YouTube の急上昇と検索から選曲します">
        <div className={styles.grid}>
          {GENRES.map((g) => (
            <StationCard
              key={g.id}
              icon={<Shuffle size={20} />}
              title={g.label}
              description="急上昇から"
              onPlay={() => play(`${g.label}ラジオ`, { source: "genre", genreId: g.id })}
            />
          ))}
        </div>
      </Section>

      <Section
        title="カスタムラジオ局"
        description="対象チャンネル・除外条件・長さなどを組み合わせて保存できます"
        actions={
          <Button icon={<Plus size={14} />} onClick={() => setEditing("new")}>
            新しいラジオ局
          </Button>
        }
      >
        {stations.length === 0 ? (
          <EmptyState compact icon={Radio} title="カスタムラジオ局はまだありません" />
        ) : (
          <div className={styles.list}>
            {stations.map((s) => (
              <div key={s.id} className={styles.saved}>
                <button type="button" className={styles.savedPlay} aria-label={`${s.name} を再生`} onClick={() => play(s.name, s.config, s.id)}>
                  <Play size={16} fill="currentColor" />
                </button>
                <div className={styles.nowText}>
                  <p className={styles.nowTitle}>{s.name}</p>
                  <p className={styles.muted}>
                    {describeStation(s.config)}
                    {s.lastPlayedAt && `・${formatRelative(s.lastPlayedAt)}に再生`}
                  </p>
                </div>
                <IconButton label="編集" size="sm" onClick={() => setEditing(s)}>
                  <Pencil size={14} />
                </IconButton>
                <IconButton label="削除" size="sm" onClick={() => void remove(s)}>
                  <Trash2 size={14} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </Section>

      <StationEditor
        open={editing != null}
        station={editing === "new" ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          load();
        }}
      />
    </>
  );
}

function StationCard({ icon, title, description, onPlay }: { icon: React.ReactNode; title: string; description: string; onPlay: () => void }) {
  return (
    <button type="button" className={styles.station} onClick={onPlay}>
      <div className={styles.stationIcon}>{icon}</div>
      <p className={styles.stationTitle}>{title}</p>
      <p className={styles.stationDescription}>{description}</p>
      <span className={styles.stationPlay}>
        <Play size={14} fill="currentColor" />
      </span>
    </button>
  );
}
