import { NavLink } from "react-router";

import { SCREENS, SECTION_LABELS, type NavSection } from "@/app/screens";
import styles from "./Sidebar.module.css";

const ORDER: NavSection[] = ["main", "collection", "ai"];

export function Sidebar() {
  const settings = SCREENS.find((s) => s.key === "settings");
  return (
    <nav className={styles.sidebar} aria-label="メインナビゲーション">
      <div className={styles.brand}>
        <img
          src={`${import.meta.env.BASE_URL}icon.svg`}
          alt=""
          className={styles.logo}
        />
        <span className={styles.brandName}>Stream Player</span>
      </div>

      <div className={styles.scroll}>
        {ORDER.map((section) => (
          <div key={section} className={styles.group}>
            {SECTION_LABELS[section] && (
              <p className={styles.groupLabel}>{SECTION_LABELS[section]}</p>
            )}
            {SCREENS.filter((s) => s.section === section).map((s) => (
              <NavItem key={s.key} to={s.path} label={s.label} icon={s.icon} />
            ))}
          </div>
        ))}
      </div>

      {settings && (
        <div className={styles.footer}>
          <NavItem
            to={settings.path}
            label={settings.label}
            icon={settings.icon}
          />
        </div>
      )}
    </nav>
  );
}

function NavItem({
  to,
  label,
  icon: Icon,
}: {
  to: string;
  label: string;
  icon: (typeof SCREENS)[number]["icon"];
}) {
  return (
    <NavLink
      to={to}
      title={label}
      className={({ isActive }) =>
        isActive ? `${styles.item} ${styles.active}` : styles.item
      }
    >
      <Icon size={17} strokeWidth={1.9} className={styles.itemIcon} />
      <span className={styles.itemLabel}>{label}</span>
    </NavLink>
  );
}
