import { useEffect } from "react";

import { useSetting } from "@/stores/settingsStore";

/** 設定のテーマを <html data-theme> に反映する（"system" は OS に追従） */
export function useTheme() {
  const theme = useSetting("theme");
  useEffect(() => {
    const root = document.documentElement;
    if (theme !== "system") {
      root.dataset.theme = theme;
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => (root.dataset.theme = mq.matches ? "light" : "dark");
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);
}
