import styles from "./Tabs.module.css";

export interface TabDef<T extends string> {
  value: T;
  label: string;
  count?: number;
}

interface Props<T extends string> {
  tabs: readonly TabDef<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: Props<T>) {
  return (
    <div role="tablist" aria-label={label} className={styles.tabs}>
      {tabs.map((t) => (
        <button
          key={t.value}
          type="button"
          role="tab"
          aria-selected={t.value === value}
          className={styles.tab}
          onClick={() => onChange(t.value)}
        >
          {t.label}
          {t.count != null && <span className={styles.count}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
