import { useEffect } from "react";
import { CircleAlert } from "lucide-react";

import { AppRouter } from "@/app/router";
import { useTheme } from "@/app/useTheme";
import { Button } from "@/components/ui/Button";
import { useApiKeyStore } from "@/stores/apiKeyStore";
import { useSettingsStore } from "@/stores/settingsStore";
import styles from "./App.module.css";

export function App() {
  const status = useSettingsStore((s) => s.status);
  const loadError = useSettingsStore((s) => s.loadError);
  const load = useSettingsStore((s) => s.load);
  const flush = useSettingsStore((s) => s.flush);
  const loadKeys = useApiKeyStore((s) => s.load);
  useTheme();

  useEffect(() => {
    void load();
    void loadKeys();
    const onUnload = () => void flush();
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [load, loadKeys, flush]);

  if (status === "error") {
    return (
      <div className={styles.center}>
        <CircleAlert size={28} className={styles.errorIcon} />
        <p className={styles.title}>起動できませんでした</p>
        <p className={styles.message} data-selectable>
          {loadError}
        </p>
        <Button variant="primary" onClick={() => void load()}>
          再試行
        </Button>
      </div>
    );
  }

  if (status !== "ready") {
    return <div className={styles.center} aria-busy />;
  }

  return <AppRouter />;
}
