import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";

import { SCREENS } from "@/app/screens";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { Select, type Option } from "@/components/ui/Select";
import { Slider } from "@/components/ui/Slider";
import { Toggle } from "@/components/ui/Toggle";
import { errorMessage } from "@/lib/errors";
import { formatMinutes } from "@/lib/format";
import { ipc, isTauri } from "@/lib/ipc";
import { useSettingsStore } from "@/stores/settingsStore";
import { toast } from "@/stores/toastStore";
import { PLAYBACK_RATES, type AppInfo, type ScreenKey, type Theme, type VideoSize } from "@/types/settings";
import { AiKnowledge } from "./AiKnowledge";
import { AiSettings } from "./AiSettings";
import { ApiKeyField } from "./ApiKeyField";
import { SettingsGroup, SettingsRow } from "./SettingsRow";
import { SyncSettings } from "./SyncSettings";
import styles from "./SettingsPage.module.css";

const THEME_OPTIONS: Option<Theme>[] = [
  { value: "dark", label: "ダーク" },
  { value: "light", label: "ライト" },
  { value: "system", label: "システム" },
];

const VIDEO_SIZE_OPTIONS: Option<VideoSize>[] = [
  { value: "small", label: "小さく" },
  { value: "large", label: "大きく" },
];

const SCREEN_OPTIONS: Option<ScreenKey>[] = SCREENS.map((s) => ({ value: s.key, label: s.label }));

const RATE_OPTIONS: Option<number>[] = PLAYBACK_RATES.map((r) => ({
  value: r,
  label: r === 1 ? "標準 (1x)" : `${r}x`,
}));

const INTERVAL_OPTIONS: Option<number>[] = [15, 30, 60, 180, 360, 720, 1440].map((m) => ({
  value: m,
  label: `${formatMinutes(m)}ごと`,
}));

const SLEEP_OPTIONS: Option<number>[] = [0, 15, 30, 45, 60, 90, 120].map((m) => ({
  value: m,
  label: m === 0 ? "オフ" : formatMinutes(m),
}));

function QuotaRow() {
  const [q, setQ] = useState<{ usedToday: number; dailyLimit: number } | null>(null);
  useEffect(() => {
    ipc.ytQuota().then(setQ).catch(() => {});
  }, []);
  const pct = q ? Math.min(100, Math.round((q.usedToday / q.dailyLimit) * 100)) : 0;
  return (
    <SettingsRow
      label="今日の YouTube API 使用量"
      description="1 日 10,000 ユニット。日本時間の 17 時ごろにリセットされます。検索は 1 回 100、それ以外はほぼ 1 です"
      value={q ? `${q.usedToday.toLocaleString()} / ${q.dailyLimit.toLocaleString()}（${pct}%）` : undefined}
    >
      <div className={styles.quotaBar}>
        <span style={{ width: `${pct}%` }} data-high={pct >= 80 || undefined} />
      </div>
    </SettingsRow>
  );
}

export function SettingsPage() {
  const s = useSettingsStore((st) => st.settings);
  const update = useSettingsStore((st) => st.update);
  const reset = useSettingsStore((st) => st.reset);
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    ipc.getAppInfo().then(setInfo).catch((e) => toast.error(errorMessage(e)));
  }, []);


  return (
    <>
      <PageHeader title="設定" subtitle="変更は自動で保存されます" />

      <SettingsGroup
        title="YouTube"
        description={
          isTauri()
            ? "キーはこのPCの資格情報マネージャーに暗号化して保存され、アプリの画面やデータベースには残りません。"
            : "キーはこの端末のこのアプリの中だけに保存されます。Google ドライブの同期には含まれないので、端末ごとに登録してください。"
        }
      >
        <ApiKeyField
          kind="youtube"
          title="YouTube Data API キー"
          description="動画・チャンネルの検索と新着取得に使用します"
          placeholder="AIza..."
          helpUrl="https://console.cloud.google.com/apis/library/youtube.googleapis.com"
        />
        <QuotaRow />
      </SettingsGroup>

      <AiSettings />

      <AiKnowledge />

      <SyncSettings />

      <SettingsGroup title="再生">
        <SettingsRow label="自動再生" description="キューが終わったら、ラジオの条件に合う次の動画を自動で再生します">
          <Toggle label="自動再生" checked={s.autoplay} onChange={(v) => update({ autoplay: v })} />
        </SettingsRow>
        <SettingsRow label="AI 自動選局" description="次に流す動画を AI ディレクターがあなたの好みから選びます">
          <Toggle label="AI 自動選局" checked={s.autoSelect} onChange={(v) => update({ autoSelect: v })} />
        </SettingsRow>
        <SettingsRow label="音量" value={`${s.volume}`}>
          <div className={styles.slider}>
            <Slider label="音量" value={s.volume} onChange={(v) => update({ volume: v })} />
          </div>
        </SettingsRow>
        <SettingsRow label="再生速度">
          <Select label="再生速度" value={s.playbackRate} options={RATE_OPTIONS} onChange={(v) => update({ playbackRate: v })} />
        </SettingsRow>
        <SettingsRow
          label="視聴済みにする割合"
          description="この割合以上再生した動画を「視聴済み」にします。開いただけでは視聴済みになりません"
          value={`${s.watchedThreshold}%`}
        >
          <div className={styles.slider}>
            <Slider
              label="視聴済みにする割合"
              value={s.watchedThreshold}
              min={50}
              max={100}
              step={5}
              onChange={(v) => update({ watchedThreshold: v })}
            />
          </div>
        </SettingsRow>
        <SettingsRow label="スリープタイマー" description="既定の時間。プレイヤーからいつでも開始・解除できます">
          <Select label="スリープタイマー" value={s.sleepTimerMin} options={SLEEP_OPTIONS} onChange={(v) => update({ sleepTimerMin: v })} />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="視聴済みの扱い" description="「もう見た」動画をどう扱うかを決めます">
        <SettingsRow label="再生バーに「視聴済みにする」ボタンを出す" description="下の再生バーの ✓ ボタンで、再生中の動画をもう見たことにできます">
          <Toggle label="視聴済みボタン" checked={s.showMarkWatchedButton} onChange={(v) => update({ showMarkWatchedButton: v })} />
        </SettingsRow>
        <SettingsRow label="視聴済みにしたら次の動画へ進む">
          <Toggle label="次へ進む" checked={s.markWatchedSkips} disabled={!s.showMarkWatchedButton} onChange={(v) => update({ markWatchedSkips: v })} />
        </SettingsRow>
        <SettingsRow label="視聴済みの動画をわかりやすく表示" description="サムネイルを暗くして「視聴済み」と表示します（チャンネルページ・一覧など）">
          <Toggle label="視聴済みを表示" checked={s.highlightWatched} onChange={(v) => update({ highlightWatched: v })} />
        </SettingsRow>
        <SettingsRow
          label="選曲で視聴済みを流さない"
          description="シャッフル再生・ラジオ・AI の選曲・自動再生で、視聴済みの動画を外します。ラジオ局ごとに「視聴済みも流す」と指定した場合はそちらが優先されます"
        >
          <Toggle label="選曲で視聴済みを流さない" checked={s.excludeWatchedInRandom} onChange={(v) => update({ excludeWatchedInRandom: v })} />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="表示">
        <SettingsRow label="テーマ">
          <Segmented label="テーマ" value={s.theme} options={THEME_OPTIONS} onChange={(v) => update({ theme: v })} />
        </SettingsRow>
        <SettingsRow label="起動時の画面">
          <Select label="起動時の画面" value={s.startupScreen} options={SCREEN_OPTIONS} onChange={(v) => update({ startupScreen: v })} />
        </SettingsRow>
        <SettingsRow label="動画の表示サイズ" description="ラジオモードでは常に小さく表示されます">
          <Segmented label="動画の表示サイズ" value={s.videoSize} options={VIDEO_SIZE_OPTIONS} onChange={(v) => update({ videoSize: v })} />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="データ">
        <SettingsRow
          label="新着動画の取得間隔"
          description="登録チャンネルの新着確認はクォータを消費しない方法で行いますが、間隔を短くしすぎないことをおすすめします"
        >
          <Select
            label="新着動画の取得間隔"
            value={s.fetchIntervalMin}
            options={INTERVAL_OPTIONS}
            onChange={(v) => update({ fetchIntervalMin: v })}
          />
        </SettingsRow>
        <SettingsRow label="データベース" description={info?.dbPath ?? "読み込み中…"} selectable>
          <span className={styles.meta}>
            v{info?.version ?? "-"} ・ スキーマ {info?.schemaVersion ?? "-"}
          </span>
        </SettingsRow>
        <SettingsRow label="設定を初期値に戻す" description="APIキー・チャンネル・視聴データは削除されません">
          <Button
            variant="danger"
            icon={<RotateCcw size={14} />}
            onClick={() => {
              if (window.confirm("設定を初期値に戻しますか？")) void reset();
            }}
          >
            初期化
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </>
  );
}
