import type { ReactNode } from "react";

import styles from "./SettingsPage.module.css";

export function SettingsGroup({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className={styles.group}>
      <h2 className={styles.groupTitle}>{title}</h2>
      {description && <p className={styles.groupDescription}>{description}</p>}
      <div className={styles.card}>{children}</div>
    </section>
  );
}

export function SettingsRow({
  label,
  description,
  value,
  selectable,
  children,
}: {
  label: string;
  description?: string;
  /** ラベル横に出す現在値（スライダー用） */
  value?: string;
  selectable?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={styles.row}>
      <div className={styles.rowText}>
        <p className={styles.rowLabel}>
          {label}
          {value && <span className={styles.rowValue}>{value}</span>}
        </p>
        {description && (
          <p className={styles.rowDescription} data-selectable={selectable || undefined}>
            {description}
          </p>
        )}
      </div>
      <div className={styles.rowControl}>{children}</div>
    </div>
  );
}
