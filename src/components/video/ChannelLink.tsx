import type { MouseEvent } from "react";
import { useNavigate } from "react-router";

import { usePlayerStore } from "@/features/player/playerStore";
import styles from "./video.module.css";

/** チャンネル名。押すとチャンネルのページへ移動する */
export function ChannelLink({ id, title, className }: { id: string; title: string; className?: string }) {
  const navigate = useNavigate();
  if (!id) return <span className={className}>{title}</span>;
  const go = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    usePlayerStore.getState().setExpanded(false);
    navigate(`/channel/${id}`);
  };
  return (
    <button type="button" className={[styles.channelLink, className].filter(Boolean).join(" ")} onClick={go} onDoubleClick={(e) => e.stopPropagation()} title={`${title} のチャンネルを開く`}>
      {title}
    </button>
  );
}
