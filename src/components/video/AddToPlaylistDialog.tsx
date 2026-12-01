import { useState } from "react";
import { ListPlus, Plus } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { TextInput } from "@/components/ui/TextInput";
import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import type { Video } from "@/types/youtube";
import styles from "./video.module.css";

export function AddToPlaylistDialog({ videos, onClose }: { videos: Video[] | null; onClose: () => void }) {
  const playlists = useLibraryStore((s) => s.playlists);
  const bump = useLibraryStore((s) => s.bump);
  const [name, setName] = useState("");

  const add = async (id: number, label: string) => {
    if (!videos) return;
    try {
      const n = await ipc.playlistAddVideos(id, videos.map((v) => v.id));
      toast.success(n > 0 ? `「${label}」に追加しました` : "すでに追加されています");
      bump();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const create = async () => {
    if (!videos || !name.trim()) return;
    try {
      await ipc.playlistCreate(name, videos.map((v) => v.id));
      toast.success(`「${name}」を作成しました`);
      setName("");
      bump();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <Dialog open={videos != null} title="プレイリストに追加" onClose={onClose} width={420}>
      <div className={styles.playlistPick}>
        {playlists
          .filter((p) => !p.youtubePlaylistId)
          .map((p) => (
            <button key={p.id} type="button" className={styles.playlistOption} onClick={() => void add(p.id, p.name)}>
              <ListPlus size={15} />
              <span>{p.name}</span>
              <span className={styles.muted}>{p.itemCount} 件</span>
            </button>
          ))}
      </div>
      <form
        className={styles.newPlaylist}
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <TextInput placeholder="新しいプレイリスト名" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
        <Button type="submit" variant="primary" icon={<Plus size={14} />} disabled={!name.trim()}>
          作成
        </Button>
      </form>
    </Dialog>
  );
}
