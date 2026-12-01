import { ChevronDown } from "lucide-react";

import styles from "./Select.module.css";

export interface Option<T extends string | number> {
  value: T;
  label: string;
}

interface Props<T extends string | number> {
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  label: string;
  disabled?: boolean;
}

export function Select<T extends string | number>({ value, options, onChange, label, disabled }: Props<T>) {
  return (
    <span className={styles.wrap}>
      <select
        className={styles.select}
        value={String(value)}
        aria-label={label}
        disabled={disabled}
        onChange={(e) => {
          const opt = options.find((o) => String(o.value) === e.target.value);
          if (opt) onChange(opt.value);
        }}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown size={14} className={styles.chevron} aria-hidden />
    </span>
  );
}
