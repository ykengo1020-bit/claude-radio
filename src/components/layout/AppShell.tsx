import { useEffect, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { registerNavigator, setCurrentPath } from "@/app/navigation";

import { SCREENS } from "@/app/screens";
import { Toaster } from "@/components/ui/Toaster";
import { PlayerHost } from "@/features/player/PlayerHost";
import { usePlayerStore } from "@/features/player/playerStore";
import { useLibraryStore } from "@/stores/libraryStore";
import { toggleMute } from "@/features/player/volume";
import { SyncChip } from "@/features/sync/SyncChip";
import { useSyncStore } from "@/features/sync/syncStore";
import { useChannelRefresh } from "./useChannelRefresh";
import { MiniPlayer } from "./MiniPlayer";
import { Sidebar } from "./Sidebar";
import { TabBar } from "./TabBar";
import styles from "./AppShell.module.css";

export function AppShell({ children }: { children: ReactNode }) {
  useScreenShortcuts();
  useNavigationBridge();
  useChannelRefresh();
  useEffect(() => {
    void usePlayerStore.getState().init();
    void useLibraryStore.getState().load();
    return useSyncStore.getState().startAuto();
  }, []);
  return (
    <div className={styles.shell}>
      <Sidebar />
      <main className={styles.main}>
        <div className={styles.content}>{children}</div>
      </main>
      <PlayerHost />
      <MiniPlayer />
      <TabBar />
      <SyncChip />
      <Toaster />
    </div>
  );
}

/** Ctrl + 1〜9 で画面を切り替える */
function useScreenShortcuts() {
  const navigate = useNavigate();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // スペースキーで再生・一時停止（入力欄では無効）
      const t = e.target as HTMLElement;
      const typing =
        t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.isContentEditable;
      if (!typing && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const p = usePlayerStore.getState();
        if (e.code === "Space") {
          e.preventDefault();
          p.togglePlay();
          return;
        }
        if (
          p.current &&
          (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
          !document.querySelector("[role=dialog]")
        ) {
          e.preventDefault();
          p.seek(
            Math.max(0, p.positionSec + (e.key === "ArrowLeft" ? -10 : 10)),
          );
          return;
        }
        if (e.key === "m" || e.key === "M") {
          toggleMute();
          return;
        }
      }
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1) return;
      const screen = SCREENS[n - 1];
      if (screen) {
        e.preventDefault();
        navigate(screen.path);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);
}

function useNavigationBridge() {
  const navigate = useNavigate();
  const location = useLocation();
  // マウスの「戻る・進む」ボタン、Alt+←/→
  useEffect(() => {
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        navigate(-1);
      } else if (e.button === 4) {
        e.preventDefault();
        navigate(1);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      if (e.key === "ArrowLeft") navigate(-1);
      if (e.key === "ArrowRight") navigate(1);
    };
    window.addEventListener("mouseup", onMouse);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mouseup", onMouse);
      window.removeEventListener("keydown", onKey);
    };
  }, [navigate]);
  useEffect(() => {
    registerNavigator((p) => navigate(p));
    return () => registerNavigator(null);
  }, [navigate]);
  useEffect(() => {
    setCurrentPath(location.pathname);
    // 画面を移ったら先頭から表示し、大きな動画表示は小さく戻す
    document.querySelector("main")?.scrollTo({ top: 0 });
    if (usePlayerStore.getState().expanded)
      usePlayerStore.getState().setExpanded(false);
  }, [location.pathname]);
}
