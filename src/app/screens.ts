import {
  Bot,
  Compass,
  Eye,
  History,
  House,
  Library,
  Radio,
  Settings,
  Tv,
  type LucideIcon,
} from "lucide-react";

import type { ScreenKey } from "@/types/settings";

export type NavSection = "main" | "collection" | "ai" | "system";

export interface ScreenDef {
  key: ScreenKey;
  path: string;
  label: string;
  icon: LucideIcon;
  section: NavSection;
}

/** 画面の定義（コンポーネントを含まないメタ情報）。サイドバー・設定画面・ルーティングが参照する */
export const SCREENS: readonly ScreenDef[] = [
  { key: "home", path: "/home", label: "ホーム", icon: House, section: "main" },
  { key: "discover", path: "/discover", label: "見つける", icon: Compass, section: "main" },
  { key: "radio", path: "/radio", label: "ラジオ", icon: Radio, section: "main" },
  { key: "channels", path: "/channels", label: "マイチャンネル", icon: Tv, section: "collection" },
  { key: "library", path: "/library", label: "ライブラリ", icon: Library, section: "collection" },
  { key: "watch", path: "/watch", label: "視聴状況", icon: Eye, section: "collection" },
  { key: "history", path: "/history", label: "履歴", icon: History, section: "collection" },
  { key: "ai", path: "/ai", label: "AI ディレクター", icon: Bot, section: "ai" },
  { key: "settings", path: "/settings", label: "設定", icon: Settings, section: "system" },
];

export const SECTION_LABELS: Record<NavSection, string | null> = {
  main: null,
  collection: "コレクション",
  ai: "AI",
  system: null,
};

export function screenPath(key: ScreenKey): string {
  return SCREENS.find((s) => s.key === key)?.path ?? "/home";
}
