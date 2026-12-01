import { useEffect, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { registerNavigator, setCurrentPath } from "@/app/navigation";

import { SCREENS } from "@/app/screens";
import { Toaster } from "@/components/ui/Toaster";
import { isTauri } from "@/lib/ipc";
import { MiniPlayer } from "./MiniPlayer";
import { Sidebar } from "./Sidebar";
import styles from "./AppShell.module.css";

export function AppShell({ children }: { children: ReactNode }) {
  useScreenShortcuts();
  useNavigationBridge();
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
