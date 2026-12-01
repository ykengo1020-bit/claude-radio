import { CircleAlert, CircleCheck, Info, X } from "lucide-react";

import { useToastStore, type ToastKind } from "@/stores/toastStore";
import styles from "./Toaster.module.css";

const ICONS: Record<ToastKind, typeof Info> = { info: Info, success: CircleCheck, error: CircleAlert };

export function Toaster() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);
  return (
    <div className={styles.region} role="status" aria-live="polite">
      {toasts.map((t) => {
        const Icon = ICONS[t.kind];
        return (
          <div key={t.id} className={styles.toast} data-kind={t.kind}>
            <Icon size={16} className={styles.icon} />
            <span className={styles.message} data-selectable>
              {t.message}
            </span>
            <button type="button" className={styles.close} aria-label="閉じる" onClick={() => dismiss(t.id)}>
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
