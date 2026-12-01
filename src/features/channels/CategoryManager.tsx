import { useState, type FormEvent } from "react";
import { Check, Pencil, Plus, Trash2 } from "lucide-react";

import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { TextInput } from "@/components/ui/TextInput";
import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import styles from "./ChannelsPage.module.css";

const SUGGESTIONS = ["ゲーム", "雑談", "音楽", "アニメ", "ニュース", "作業用"];

export function CategoryManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const categories = useLibraryStore((s) => s.categories);
  const bump = useLibraryStore((s) => s.bump);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      bump();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const create = (e?: FormEvent, value = name) => {
    e?.preventDefault();
    if (!value.trim()) return;
    void run(async () => {
      await ipc.categoryCreate(value.trim());
      setName("");
    });
  };

  const unused = SUGGESTIONS.filter((s) => !categories.some((c) => c.name === s));

  return (
    <Dialog open={open} title="カテゴリー" onClose={onClose} width={440}>
      <div className={styles.catList}>
        {categories.map((c) => (
          <div key={c.id} className={styles.catRow}>
            {editing?.id === c.id ? (
              <form
                className={styles.catEdit}
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(() => ipc.categoryRename(c.id, editing.name)).then(() => setEditing(null));
                }}
              >
                <TextInput value={editing.name} autoFocus maxLength={30} onChange={(e) => setEditing({ id: c.id, name: e.target.value })} />
                <IconButton label="保存" size="sm" type="submit">
                  <Check size={14} />
                </IconButton>
              </form>
            ) : (
              <>
                <span className={styles.catName}>{c.name}</span>
                <span className={styles.muted}>{c.channelCount} チャンネル</span>
                <IconButton label="名前を変更" size="sm" onClick={() => setEditing({ id: c.id, name: c.name })}>
                  <Pencil size={13} />
                </IconButton>
                <IconButton
                  label="削除"
                  size="sm"
                  onClick={() => window.confirm(`カテゴリー「${c.name}」を削除しますか？（チャンネルは削除されません）`) && void run(() => ipc.categoryDelete(c.id))}
                >
                  <Trash2 size={13} />
                </IconButton>
              </>
            )}
          </div>
        ))}
        {categories.length === 0 && <p className={styles.muted}>まだカテゴリーがありません</p>}
      </div>
      <form className={styles.catNew} onSubmit={create}>
        <TextInput placeholder="新しいカテゴリー名" value={name} maxLength={30} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" variant="primary" icon={<Plus size={14} />} disabled={!name.trim()}>
          作成
        </Button>
      </form>
      {unused.length > 0 && (
        <div className={styles.suggest}>
          {unused.map((s) => (
            <button key={s} type="button" className={styles.chip} onClick={() => create(undefined, s)}>
              + {s}
            </button>
          ))}
        </div>
      )}
    </Dialog>
  );
}
