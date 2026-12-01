import { useMemo, useState, type FormEvent } from "react";
import { Layers, Plus, RefreshCw, Search, Tv } from "lucide-react";
import { useNavigate } from "react-router";

import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { TextInput } from "@/components/ui/TextInput";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { ipc } from "@/lib/ipc";
import { useApiKeyStore } from "@/stores/apiKeyStore";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import type { Channel } from "@/types/youtube";
import { CategoryManager } from "./CategoryManager";
import { ChannelDetail } from "./ChannelDetail";
import styles from "./ChannelsPage.module.css";

export function ChannelsPage() {
  const navigate = useNavigate();
  const channels = useLibraryStore((s) => s.channels);
  const categories = useLibraryStore((s) => s.categories);
  const loaded = useLibraryStore((s) => s.loaded);
  const bump = useLibraryStore((s) => s.bump);
  const hasKey = useApiKeyStore((s) => s.statuses.youtube?.configured ?? false);
  const [input, setInput] = useState("");
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<number | "none" | null>(null);
  const [text, setText] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    setAdding(true);
    try {
      const r = await ipc.channelAdd(input.trim());
      toast.success(`「${r.channel.title}」を登録しました（動画 ${r.videoCount} 件）`);
      setInput("");
      bump();
      setSelected(r.channel.id);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      const r = await ipc.channelRefresh(true);
      toast.success(
        r.newVideos > 0 ? `新着動画が ${r.newVideos} 件見つかりました` : `${r.checked} チャンネルを確認しました（新着なし）`,
      );
      if (r.failed) toast.error(`${r.failed} チャンネルは確認できませんでした`);
      bump();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRefreshing(false);
    }
  };

  const shown = useMemo(() => {
    const q = text.trim().toLowerCase();
    return channels.filter((c) => {
      if (filter === "none" && c.categoryIds.length > 0) return false;
      if (typeof filter === "number" && !c.categoryIds.includes(filter)) return false;
      if (q && !c.title.toLowerCase().includes(q) && !(c.handle ?? "").toLowerCase().includes(q) && !c.note.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [channels, filter, text]);

  const selectedChannel = channels.find((c) => c.id === selected) ?? null;

  return (
    <>
      <PageHeader
        title="マイチャンネル"
        subtitle="YouTube の登録とは別の、このアプリだけのチャンネルリストです"
        actions={
          <>
            <Button icon={<Layers size={14} />} onClick={() => setManaging(true)}>
              カテゴリー
            </Button>
            <Button icon={<RefreshCw size={14} />} loading={refreshing} disabled={!channels.length} onClick={() => void refresh()}>
              新着を確認
            </Button>
          </>
        }
      />

      <form className={styles.addRow} onSubmit={add}>
        <TextInput
          icon={<Plus size={16} />}
          placeholder="チャンネルの URL・@ハンドル・チャンネル ID・動画の URL を貼り付け"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={!hasKey}
        />
        <Button type="submit" variant="primary" loading={adding} disabled={!input.trim() || !hasKey}>
          追加
        </Button>
        <Button icon={<Search size={14} />} onClick={() => navigate("/discover")}>
          検索から追加
        </Button>
      </form>
      {!hasKey && <p className={styles.note}>チャンネルの追加には YouTube API キーが必要です（設定画面）。</p>}

      {channels.length > 0 && (
        <div className={styles.filters}>
          <div className={styles.chips}>
            <Chip active={filter == null} onClick={() => setFilter(null)}>
              すべて {channels.length}
            </Chip>
            {categories.map((c) => (
              <Chip key={c.id} active={filter === c.id} onClick={() => setFilter(c.id)}>
                {c.name} {c.channelCount}
              </Chip>
            ))}
            <Chip active={filter === "none"} onClick={() => setFilter("none")}>
              未分類
            </Chip>
          </div>
          <div className={styles.searchBox}>
            <TextInput icon={<Search size={14} />} placeholder="絞り込み" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
        </div>
      )}

      {loaded && channels.length === 0 ? (
        <EmptyState
          icon={Tv}
          title="チャンネルはまだありません"
          description="上の欄に URL や @ハンドルを貼り付けるか、「見つける」で検索して登録できます。登録したチャンネルの新着は自動で確認されます。"
        />
      ) : (
        <div className={styles.grid}>
          {shown.map((c) => (
            <ChannelCard key={c.id} channel={c} onOpen={() => setSelected(c.id)} />
          ))}
        </div>
      )}

      <ChannelDetail channel={selectedChannel} onClose={() => setSelected(null)} />
      <CategoryManager open={managing} onClose={() => setManaging(false)} />
    </>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" className={styles.chip} aria-pressed={active} onClick={onClick}>
      {children}
    </button>
  );
}

function ChannelCard({ channel: c, onOpen }: { channel: Channel; onOpen: () => void }) {
  const categories = useLibraryStore((s) => s.categories);
  const names = categories.filter((x) => c.categoryIds.includes(x.id)).map((x) => x.name);
  return (
    <button type="button" className={styles.card} onClick={onOpen}>
      {c.thumbnailUrl ? <img className={styles.avatar} src={c.thumbnailUrl} alt="" /> : <div className={styles.avatar}><Tv size={20} /></div>}
      <div className={styles.cardText}>
        <p className={styles.cardTitle}>{c.title}</p>
        <p className={styles.muted}>
          {c.unwatchedCount > 0 ? `未視聴 ${c.unwatchedCount}` : "すべて視聴済み"}
          {c.latestVideo?.publishedAt && `・最新 ${formatRelative(c.latestVideo.publishedAt)}`}
        </p>
        {(names.length > 0 || c.excludeFromRadio) && (
          <div className={styles.tags}>
            {names.map((n) => (
              <span key={n} className={styles.tag}>
                {n}
              </span>
            ))}
            {c.excludeFromRadio && <span className={styles.tagMuted}>ラジオ除外</span>}
          </div>
        )}
      </div>
    </button>
  );
}
