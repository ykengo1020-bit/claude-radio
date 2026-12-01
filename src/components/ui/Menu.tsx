import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import styles from "./Menu.module.css";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
}

interface Props {
  anchor: { x: number; y: number } | null;
  items: MenuItem[];
  onClose: () => void;
}

/** クリック位置に出るメニュー。外側クリック・Esc・スクロールで閉じる */
export function Menu({ anchor, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!anchor || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const left = Math.min(anchor.x, window.innerWidth - r.width - 8);
    const top = anchor.y + r.height > window.innerHeight - 8 ? Math.max(8, anchor.y - r.height) : anchor.y;
    setPos({ left, top });
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return;
    const close = (e: Event) => {
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("wheel", close, { passive: true });
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("wheel", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [anchor, onClose]);

  if (!anchor) return null;
  return createPortal(
    <div
      ref={ref}
      role="menu"
      className={styles.menu}
      style={{ left: pos?.left ?? anchor.x, top: pos?.top ?? anchor.y, visibility: pos ? "visible" : "hidden" }}
    >
      {items.map((it) => (
        <div key={it.label}>
          {it.separatorBefore && <div className={styles.sep} />}
          <button
            type="button"
            role="menuitem"
            className={styles.item}
            data-danger={it.danger || undefined}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onSelect();
            }}
          >
            <span className={styles.icon}>{it.icon}</span>
            {it.label}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

/** メニューの開閉状態 */
export function useMenu() {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  return {
    anchor,
    open: (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      setAnchor({ x: e.clientX, y: e.clientY });
    },
    close: () => setAnchor(null),
  };
}
