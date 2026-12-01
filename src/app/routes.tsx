import type { ComponentType } from "react";

import { HomePage } from "@/features/home/HomePage";
import { DiscoverPage } from "@/features/discover/DiscoverPage";
import { RadioPage } from "@/features/radio/RadioPage";
import { ChannelsPage } from "@/features/channels/ChannelsPage";
import { LibraryPage } from "@/features/library/LibraryPage";
import { WatchStatusPage } from "@/features/watch-status/WatchStatusPage";
import { AiDirectorPage } from "@/features/ai-director/AiDirectorPage";
import { HistoryPage } from "@/features/history/HistoryPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import type { ScreenKey } from "@/types/settings";

/** 画面キー → 画面コンポーネント（メタ情報は screens.ts） */
export const SCREEN_COMPONENTS: Record<ScreenKey, ComponentType> = {
  home: HomePage,
  discover: DiscoverPage,
  radio: RadioPage,
  channels: ChannelsPage,
  library: LibraryPage,
  watch: WatchStatusPage,
  ai: AiDirectorPage,
  history: HistoryPage,
  settings: SettingsPage,
};
