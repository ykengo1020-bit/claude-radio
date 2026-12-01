import { RefreshCw } from "lucide-react";

import { useSyncStore } from "./syncStore";
import styles from "./SyncChip.module.css";

/** Web 版で Google の確認が必要になったときだけ出る「タップして同期」 */
export function SyncChip() {
  const needsTap = useSyncStore((s) => s.needsTap);
  const syncing = useSyncStore((s) => s.syncing);
  if (!needsTap) return null;
  return (
    <button
      type="button"
      className={styles.chip}
      disabled={syncing}
      onClick={() => void useSyncStore.getState().syncNow(true)}
    >
      <RefreshCw size={14} className={syncing ? styles.spin : undefined} />
      タップしてほかの端末と同期
    </button>
  );
}
