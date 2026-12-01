import { useState } from "react";
import {
  CheckCheck,
  Clock,
  Copy,
  ExternalLink,
  Heart,
  HeartOff,
  ListEnd,
  ListPlus,
  ListStart,
  Play,
  RotateCcw,
  Tv,
  UserRound,
  Eraser,
} from "lucide-react";

import { navigateTo } from "@/app/navigation";

import type { MenuItem } from "@/components/ui/Menu";
import { usePlayerStore } from "@/features/player/playerStore";
import { errorMessage } from "@/lib/errors";
import { ipc, openExternal } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import type { Video } from "@/types/youtube";

/** 動画に対する共通操作（メニュー項目の生成） */
export function useVideoActions(onChanged?: () => void) {
  const [playlistTarget, setPlaylistTarget] = useState<Video[] | null>(null);
  const isRegistered = useLibraryStore((s) => s.isRegistered);
  const bump = useLibraryStore((s) => s.bump);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) toast.success(ok);
      onChanged?.();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const items = (video: Video): MenuItem[] => {
    const p = usePlayerStore.getState();
    const override = useLibraryStore.getState().statusOverrides[video.id];
    const v = override ? { ...video, watchStatus: override } : video;
    return [
      { label: v.watchStatus === "in_progress" ? "続きから再生" : "今すぐ再生", icon: <Play size={14} />, onSelect: () => void p.playNow([v]) },
      ...(v.watchStatus === "in_progress" ? [{ label: "最初から再生", icon: <RotateCcw size={14} />, onSelect: () => void p.playNow([v], "manual", true) }] : []),
      { label: "次に再生", icon: <ListStart size={14} />, onSelect: () => void p.enqueue([v], "next") },
      { label: "キューの最後に追加", icon: <ListEnd size={14} />, onSelect: () => void p.enqueue([v], "end") },
      {
        label: "後で聴く",
        icon: <Clock size={14} />,
        separatorBefore: true,
        onSelect: () => void run(() => ipc.watchLaterAdd([v.id]).then(() => bump()), "「後で聴く」に追加しました"),
      },
      v.favorite
        ? { label: "お気に入りから外す", icon: <HeartOff size={14} />, onSelect: () => void run(() => ipc.favoriteSet(v.id, false), "お気に入りから外しました") }
        : { label: "お気に入りに追加", icon: <Heart size={14} />, onSelect: () => void run(() => ipc.favoriteSet(v.id, true), "お気に入りに追加しました") },
      { label: "プレイリストに追加…", icon: <ListPlus size={14} />, onSelect: () => setPlaylistTarget([v]) },
      v.watchStatus === "watched"
        ? { label: "未視聴に戻す", icon: <RotateCcw size={14} />, separatorBefore: true, onSelect: () => void run(() => ipc.watchSetStatus([v.id], "unwatched").then(() => useLibraryStore.getState().overrideStatus([v.id], "unwatched")), "未視聴に戻しました") }
        : { label: "視聴済みにする", icon: <CheckCheck size={14} />, separatorBefore: true, onSelect: () => void run(() => ipc.watchSetStatus([v.id], "watched").then(() => useLibraryStore.getState().overrideStatus([v.id], "watched")), "視聴済みにしました") },
      {
        label: "チャンネルを開く",
        icon: <UserRound size={14} />,
        onSelect: () => navigateTo(`/channel/${v.channelId}`),
      },
      {
        label: isRegistered(v.channelId) ? "チャンネル登録済み" : "このチャンネルを登録",
        icon: <Tv size={14} />,
        disabled: isRegistered(v.channelId),
        onSelect: () =>
          void run(async () => {
            const r = await ipc.channelAdd(v.channelId);
            bump();
            toast.success(`「${r.channel.title}」を登録しました`);
          }),
      },
      ...(v.lastPlayedAt || v.watchStatus === "in_progress"
        ? [
            {
              label: "履歴から削除",
              icon: <Eraser size={14} />,
              onSelect: () =>
                void run(async () => {
                  await ipc.historyForgetVideo(v.id);
                  bump();
                }, "履歴と途中の再生位置を削除しました"),
            },
          ]
        : []),
      {
        label: "YouTube で開く",
        icon: <ExternalLink size={14} />,
        separatorBefore: true,
        onSelect: () => void openExternal(`https://www.youtube.com/watch?v=${v.id}`).catch((e) => toast.error(errorMessage(e))),
      },
      {
        label: "URL をコピー",
        icon: <Copy size={14} />,
        onSelect: () =>
          void navigator.clipboard
            .writeText(`https://www.youtube.com/watch?v=${v.id}`)
            .then(() => toast.success("URL をコピーしました"))
            .catch(() => toast.error("コピーできませんでした")),
      },
    ];
  };

  return { items, playlistTarget, closePlaylist: () => setPlaylistTarget(null), openPlaylist: setPlaylistTarget, run };
}
