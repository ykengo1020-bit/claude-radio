import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Brain, Eye, Plus, Trash2, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { TextInput } from "@/components/ui/TextInput";
import { Toggle } from "@/components/ui/Toggle";
import { invalidateProfile, loadProfile, profileSummary } from "@/features/ai-director/profile";
import { providerInfo } from "@/features/ai-director/providers";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { ipc } from "@/lib/ipc";
import { useSettingsStore } from "@/stores/settingsStore";
import { toast } from "@/stores/toastStore";
import type { Memory } from "@/types/ai";
import { SettingsGroup, SettingsRow } from "./SettingsRow";
import styles from "./AiSettings.module.css";

/** AI に渡すデータ・覚えた好み・会話の表示方法の設定 */
export function AiKnowledge() {
  const s = useSettingsStore((st) => st.settings);
  const update = useSettingsStore((st) => st.update);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const local = providerInfo(s.aiProvider).local;

  const load = useCallback(() => {
    ipc.aiMemoryList().then(setMemories).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>, msg?: string) => {
    try {
      await fn();
      invalidateProfile();
      load();
      if (msg) toast.success(msg);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const showPreview = async () => {
    const p = await loadProfile(true);
    if (!p) return toast.error("まとめを作れませんでした");
    const text = profileSummary(p, { data: s.aiUseProfile, memories: s.aiMemory });
    setPreview(text || "（何も渡していません）");
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    void run(() => ipc.aiMemoryAdd(draft).then(() => setDraft("")), "覚えさせました");
  };

  return (
    <SettingsGroup
      title="AI があなたについて知っていること"
      description={
        local
          ? "いまの接続先は PC の中で動く AI なので、データは PC の外に出ません。"
          : `いまの接続先は ${providerInfo(s.aiProvider).label} です。オンにした情報は、会話のたびに ${providerInfo(s.aiProvider).label} に送られます。`
      }
    >
      <SettingsRow
        label="視聴データを AI に渡す"
        description="再生履歴・聴いた長さ・時間帯・よく聴く／飛ばすチャンネル・カテゴリー・メモ・お気に入り・後で聴く。おすすめが賢くなります"
      >
        <Toggle label="視聴データを AI に渡す" checked={s.aiUseProfile} onChange={(v) => update({ aiUseProfile: v })} />
      </SettingsRow>
      <SettingsRow label="会話から好みを覚える" description="「夜は静かな曲が好き」など、話した好みを AI が覚えて次からも使います">
        <Toggle label="会話から好みを覚える" checked={s.aiMemory} onChange={(v) => update({ aiMemory: v })} />
      </SettingsRow>
      <SettingsRow label="おすすめで YouTube 検索も使う" description="マイチャンネルの未視聴に加えて新しい動画も探します（1 回およそ 200 ユニット）">
        <Toggle label="おすすめで検索も使う" checked={s.aiRecommendSearch} onChange={(v) => update({ aiRecommendSearch: v })} />
      </SettingsRow>
      <SettingsRow label="返事を少しずつ表示する" description="ChatGPT のように、書いている途中から表示します">
        <Toggle label="返事を少しずつ表示" checked={s.aiStreaming} onChange={(v) => update({ aiStreaming: v })} />
      </SettingsRow>
      <SettingsRow label="AI に渡している内容" description="実際に AI へ送っている、あなたについてのまとめを確認できます">
        <Button icon={<Eye size={14} />} onClick={() => void showPreview()}>
          表示
        </Button>
      </SettingsRow>

      <div className={styles.memories}>
        <div className={styles.memoriesHead}>
          <p className={styles.testLabel}>
            <Brain size={14} /> 覚えている好み（{memories.length}）
          </p>
          {memories.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 size={13} />}
              onClick={() => window.confirm("覚えている好みをすべて忘れさせますか？") && void run(() => ipc.aiMemoryClear(), "すべて忘れさせました")}
            >
              すべて消す
            </Button>
          )}
        </div>
        {memories.length === 0 && <p className={styles.muted}>まだありません。会話で好みを話すか、下の欄から追加できます。</p>}
        {memories.map((m) => (
          <div key={m.id} className={styles.memory}>
            <span className={styles.memoryText} data-selectable>
              {m.content}
            </span>
            <span className={styles.muted}>{formatRelative(m.createdAt)}</span>
            <IconButton label="忘れさせる" size="sm" onClick={() => void run(() => ipc.aiMemoryDelete(m.id))}>
              <X size={13} />
            </IconButton>
          </div>
        ))}
        <form className={styles.memoryAdd} onSubmit={add}>
          <TextInput placeholder="例: ホラー系は苦手 / 作業中は歌なしがいい" value={draft} maxLength={300} onChange={(e) => setDraft(e.target.value)} />
          <Button type="submit" icon={<Plus size={14} />} disabled={!draft.trim()}>
            覚えさせる
          </Button>
        </form>
      </div>

      <Dialog open={preview != null} title="AI に渡している内容" onClose={() => setPreview(null)} width={640}>
        <pre className={styles.preview} data-selectable>
          {preview}
        </pre>
      </Dialog>
    </SettingsGroup>
  );
}
