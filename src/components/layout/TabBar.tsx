import { useEffect, useState } from "react";
import { Ellipsis } from "lucide-react";
import { NavLink, useLocation } from "react-router";

import { SCREENS } from "@/app/screens";
import type { ScreenKey } from "@/types/settings";
import styles from "./TabBar.module.css";

/** スマホでいつも見える 4 つ。残りは「その他」にまとめる */
const PRIMARY: ScreenKey[] = ["home", "discover", "radio", "ai"];
const SHORT: Partial<Record<ScreenKey, string>> = { ai: "AI" };

/** スマホ用の下タブ（スマホ以外では CSS で隠れる） */
export function TabBar() {
  const [moreOpen, setMoreOpen] = useState(false);
  const location = useLocation();
  const primary = PRIMARY.map((k) => SCREENS.find((s) => s.key === k)!);
  const rest = SCREENS.filter((s) => !PRIMARY.includes(s.key));
  const inRest = rest.some((s) => location.pathname.startsWith(s.path));

  useEffect(() => setMoreOpen(false), [location.pathname]);

  return (
    <>
      <nav className={styles.tabbar} aria-label="メインナビゲーション">
        {primary.map((s) => (
          <NavLink
            key={s.key}
            to={s.path}
            className={({ isActive }) =>
              `${styles.tab} ${isActive ? styles.active : ""}`
            }
          >
            <s.icon size={22} strokeWidth={1.8} />
            <span>{SHORT[s.key] ?? s.label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className={`${styles.tab} ${inRest || moreOpen ? styles.active : ""}`}
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((o) => !o)}
        >
          <Ellipsis size={22} strokeWidth={1.8} />
          <span>その他</span>
        </button>
      </nav>

      {moreOpen && (
        <div className={styles.backdrop} onClick={() => setMoreOpen(false)}>
          <div
            className={styles.sheet}
            role="menu"
            onClick={(e) => e.stopPropagation()}
          >
            {rest.map((s) => (
              <NavLink
                key={s.key}
                to={s.path}
                role="menuitem"
                className={({ isActive }) =>
                  `${styles.sheetItem} ${isActive ? styles.active : ""}`
                }
              >
                <s.icon size={20} strokeWidth={1.8} />
                <span>{s.label}</span>
              </NavLink>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
