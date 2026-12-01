import { useEffect, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import { TextInput } from "@/components/ui/TextInput";
import { Toggle } from "@/components/ui/Toggle";
import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import type { Station, StationConfig, StationSource } from "@/types/youtube";
import { GENRES } from "./stationEngine";
import { excludeWatchedByDefault } from "./watchedFilter";
import styles from "./StationEditor.module.css";

const SOURCES: { value: StationSource; label: string }[] = [
  { value: "all_channels", label: "登録チャンネルすべて" },
  { value: "channels", label: "選んだチャンネルだけ" },
  { value: "category", label: "カテゴリー" },
  { value: "search", label: "検索キーワード" },
  { value: "genre", label: "ジャンル（急上昇）" },
  { value: "ai", label: "AI 選局" },
];

const MIN_DURATION = [
  { value: 0, label: "指定なし" },
  { value: 300, label: "5 分以上" },
  { value: 600, label: "10 分以上" },
  { value: 1200, label: "20 分以上" },
  { value: 1800, label: "30 分以上" },
  { value: 3600, label: "1 時間以上" },
];

const MAX_DURATION = [
  { value: 0, label: "指定なし" },
  { value: 600, label: "10 分まで" },
  { value: 1800, label: "30 分まで" },
  { value: 3600, label: "1 時間まで" },
];

const DEFAULT: StationConfig = { source: "all_channels", excludeLive: true, excludeShorts: true, shuffle: true };

interface Props {
  open: boolean;
  station: Station | null;
  onClose: () => void;
  onSaved: () => void;
}

export function StationEditor({ open, station, onClose, onSaved }: Props) {
  const channels = useLibraryStore((s) => s.channels);
  const categories = useLibraryStore((s) => s.categories);
  const [name, setName] = useState("");
  const [c, setC] = useState<StationConfig>(DEFAULT);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(station?.name ?? "");
    setC(station ? { ...DEFAULT, ...station.config } : { ...DEFAULT, excludeWatched: excludeWatchedByDefault() });
  }, [open, station]);

  const patch = (p: Partial<StationConfig>) => setC((x) => ({ ...x, ...p }));
  const toggleIn = <T,>(list: T[] | undefined, v: T) => (list?.includes(v) ? list.filter((x) => x !== v) : [...(list ?? []), v]);
  const local = c.source === "all_channels" || c.source === "channels" || c.source === "category";

  const save = async () => {
    setSaving(true);
    try {
      await ipc.stationSave(station?.id ?? null, name, {
        ...c,
        minDuration: c.minDuration || null,
        maxDuration: c.maxDuration || null,
      });
      toast.success("ラジオ局を保存しました");
      onSaved();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={station ? "ラジオ局を編集" : "新しいラジオ局"}
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            キャンセル
          </Button>
          <Button variant="primary" loading={saving} disabled={!name.trim()} onClick={() => void save()}>
            保存
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        <label className={styles.field}>
          <span className={styles.label}>名前</span>
          <TextInput value={name} placeholder="例: 夜の作業用" maxLength={50} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>選曲の元</span>
          <Select label="選曲の元" value={c.source} options={SOURCES} onChange={(v) => patch({ source: v })} />
        </label>

        {c.source === "channels" && (
          <div className={styles.field}>
            <span className={styles.label}>チャンネル（{c.channelIds?.length ?? 0} 件選択）</span>
            <div className={styles.checkList}>
              {channels.map((ch) => (
                <label key={ch.id} className={styles.check}>
                  <input type="checkbox" checked={c.channelIds?.includes(ch.id) ?? false} onChange={() => patch({ channelIds: toggleIn(c.channelIds, ch.id) })} />
                  {ch.title}
                </label>
              ))}
              {channels.length === 0 && <p className={styles.muted}>登録チャンネルがありません</p>}
            </div>
          </div>
        )}
        {c.source === "category" && (
          <div className={styles.field}>
            <span className={styles.label}>カテゴリー</span>
            <div className={styles.checkList}>
              {categories.map((cat) => (
                <label key={cat.id} className={styles.check}>
                  <input type="checkbox" checked={c.categoryIds?.includes(cat.id) ?? false} onChange={() => patch({ categoryIds: toggleIn(c.categoryIds, cat.id) })} />
                  {cat.name}（{cat.channelCount}）
                </label>
              ))}
              {categories.length === 0 && <p className={styles.muted}>カテゴリーがありません（マイチャンネルで作成できます）</p>}
            </div>
          </div>
        )}
        {c.source === "search" && (
          <label className={styles.field}>
            <span className={styles.label}>検索キーワード</span>
            <TextInput value={c.query ?? ""} placeholder="例: lofi hip hop" onChange={(e) => patch({ query: e.target.value })} />
          </label>
        )}
        {c.source === "genre" && (
          <label className={styles.field}>
            <span className={styles.label}>ジャンル</span>
            <Select label="ジャンル" value={c.genreId ?? "10"} options={GENRES.map((g) => ({ value: g.id, label: g.label }))} onChange={(v) => patch({ genreId: v })} />
          </label>
        )}
        {c.source === "ai" && (
          <label className={styles.field}>
            <span className={styles.label}>AI への指示</span>
            <TextInput value={c.prompt ?? ""} placeholder="例: 集中できるピアノ曲" onChange={(e) => patch({ prompt: e.target.value })} />
          </label>
        )}

        <div className={styles.row}>
          <label className={styles.field}>
            <span className={styles.label}>長さ（最短）</span>
            <Select label="最短" value={c.minDuration ?? 0} options={MIN_DURATION} onChange={(v) => patch({ minDuration: v })} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>長さ（最長）</span>
            <Select label="最長" value={c.maxDuration ?? 0} options={MAX_DURATION} onChange={(v) => patch({ maxDuration: v })} />
          </label>
        </div>

        <div className={styles.toggles}>
          {(
            [
              ["excludeWatched", "視聴済みを除外"],
              ["excludeLive", "ライブ配信を除外"],
              ["excludeShorts", "ショート動画を除外"],
              ["shuffle", "シャッフル"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className={styles.toggle}>
              <span>{label}</span>
              <Toggle label={label} checked={c[k] ?? true} onChange={(v) => patch({ [k]: v })} />
            </label>
          ))}
        </div>

        {local && c.source !== "channels" && channels.length > 0 && (
          <details className={styles.details}>
            <summary>除外するチャンネル（{c.excludedChannelIds?.length ?? 0}）</summary>
            <div className={styles.checkList}>
              {channels.map((ch) => (
                <label key={ch.id} className={styles.check}>
                  <input
                    type="checkbox"
                    checked={c.excludedChannelIds?.includes(ch.id) ?? false}
                    onChange={() => patch({ excludedChannelIds: toggleIn(c.excludedChannelIds, ch.id) })}
                  />
                  {ch.title}
                </label>
              ))}
            </div>
          </details>
        )}
      </div>
    </Dialog>
  );
}
