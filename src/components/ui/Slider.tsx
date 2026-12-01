import type { CSSProperties } from "react";

import styles from "./Slider.module.css";

interface Props {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  /** つまみを離したとき（シークバー用） */
  onCommit?: (value: number) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}

export function Slider({ value, min = 0, max = 100, step = 1, onChange, onCommit, label, disabled, className }: Props) {
  const pct = max === min ? 0 : ((value - min) / (max - min)) * 100;
  return (
    <input
      type="range"
      className={[styles.slider, className].filter(Boolean).join(" ")}
      style={{ "--pct": `${pct}%` } as CSSProperties}
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => onChange(Number(e.target.value))}
      onPointerUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
      onKeyUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
    />
  );
}
