import { HashRouter, Navigate, Route, Routes } from "react-router";

import { AppShell } from "@/components/layout/AppShell";
import { ChannelPage } from "@/features/channels/ChannelPage";
import { useSettingsStore } from "@/stores/settingsStore";
import { SCREEN_COMPONENTS } from "./routes";
import { SCREENS, screenPath } from "./screens";

export function AppRouter() {
  // 起動時の画面は最初の読み込み時点の設定で決める
  const startup = useSettingsStore.getState().settings.startupScreen;
  return (
    <HashRouter>
      <AppShell>
        <Routes>
          {SCREENS.map(({ key, path }) => {
            const Page = SCREEN_COMPONENTS[key];
            return <Route key={key} path={path} element={<Page />} />;
          })}
          <Route path="/channel/:id" element={<ChannelPage />} />
          <Route path="*" element={<Navigate to={screenPath(startup)} replace />} />
        </Routes>
      </AppShell>
    </HashRouter>
  );
}
