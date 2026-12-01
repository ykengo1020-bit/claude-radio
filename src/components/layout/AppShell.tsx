import { useEffect, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { registerNavigator, setCurrentPath } from "@/app/navigation";

import { SCREENS } from "@/app/screens";
import { Toaster } from "@/components/ui/Toaster";
import { isTauri } from "@/lib/ipc";
import { PlayerHost } from "@/features/player/PlayerHost";
import { usePlayerStore } from "@/features/player/playerStore";
import { useLibraryStore } from "@/stores/libraryStore";
import { useChannelRefresh } from "./useChannelRefresh";
import { MiniPlayer } from "./MiniPlayer";
import { Sidebar } from "./Sidebar";
import styles from "./AppShell.module.css";

export function AppShell({ children }: { children: ReactNode }) {
  useScreenShortcuts();
  useNavigationBridge();
  useChannelRefresh();
  useEffect(() => {
    void usePlayerStore.getState().init();
    void useLibraryStore.getState().load();
  }, []);
  return (
    <div className={styles.shell}>
      <Sidebar />
      <main className={styles.main}>
        {!isTauri() && (
          <div className={styles.previewBanner}>
            ブラウザプレビューで表示中です。データの保存やAPIキーの登録はデスクトップアプリで行ってください。
          </div>
        )}
        <div className={styles.content}>{children}</div>
      </main>
      <PlayerHost />
      <MiniPlayer />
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
      const typing = t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable;
      if (e.code === "Space" && !typing && !e.ctrlKey) {
        e.preventDefault();
        usePlayerStore.getState().togglePlay();
        return;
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
  useEffect(() => {
    registerNavigator((p) => navigate(p));
    return () => registerNavigator(null);
  }, [navigate]);
  useEffect(() => setCurrentPath(location.pathname), [location.pathname]);
}
