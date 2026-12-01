import { useEffect } from "react";
import { Cloud, CloudOff, LogOut, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { useSyncStore } from "@/features/sync/syncStore";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { isTauri } from "@/lib/ipc";
import { toast } from "@/stores/toastStore";
import { SettingsGroup, SettingsRow } from "./SettingsRow";
import styles from "./SettingsPage.module.css";

/** Google アカウントで、PC・iPhone・iPad の間で履歴などを共有する */
export function SyncSettings() {
  const { google, syncing, lastSyncedAt, error, needsTap, lastResult } =
    useSyncStore();

  useEffect(() => {
    void useSyncStore.getState().refreshStatus();
  }, []);

  const connect = async () => {
    try {
      await useSyncStore.getState().connect();
      toast.success("Google アカウントと連携しました");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const disconnect = async () => {
    if (
      !window.confirm(
        "Google アカウントとの連携を解除しますか？\nこの端末のデータはそのまま残ります。",
      )
    )
      return;
    const del = window.confirm(
      "Google ドライブに保存している同期データも削除しますか？\n\n「OK」: 削除する（ほかの端末とは同期できなくなります）\n「キャンセル」: 残す",
    );
    await useSyncStore.getState().disconnect(del);
    toast.success("連携を解除しました");
  };

  return (
    <SettingsGroup
      title="ほかの端末と同期（Google アカウント）"
      description="PC・iPhone・iPad で、マイチャンネル・カテゴリー・視聴済み・途中まで見た位置・再生履歴・お気に入り・プレイリスト・ラジオ局・AI が覚えた好みと会話・設定を共有します。データはあなたの Google ドライブの、このアプリ専用の見えない場所にだけ保存されます（API キーは同期しません）。"
    >
      {!google ? null : !google.available ? (
        <SettingsRow
          label="この版では使えません"
          description="Google 連携の準備ができていない版です。最新版に更新してください"
        >
          <CloudOff size={18} />
        </SettingsRow>
      ) : !google.connected ? (
        <SettingsRow
          label="Google アカウントと連携"
          description={
            isTauri()
              ? "ブラウザが開くので、Google にログインして「許可」を押してください"
              : "Google のログイン画面が開くので、ログインして「許可」を押してください"
          }
        >
          <Button icon={<Cloud size={14} />} onClick={() => void connect()}>
            連携する
          </Button>
        </SettingsRow>
      ) : (
        <>
          <SettingsRow
            label="連携中のアカウント"
            value={google.email ?? undefined}
            description="自動で 10 分ごとと、アプリを閉じるときに同期します"
          >
            <Button
              variant="ghost"
              icon={<LogOut size={14} />}
              onClick={() => void disconnect()}
            >
              解除
            </Button>
          </SettingsRow>
          <SettingsRow
            label="同期"
            description={
              error
                ? `うまくいきませんでした: ${error}`
                : needsTap
                  ? "Google の確認が必要です。「今すぐ同期」を押してください"
                  : lastSyncedAt
                    ? `最後の同期: ${formatRelative(lastSyncedAt)}${lastResult && lastResult.changed + lastResult.removed > 0 ? `（${lastResult.changed} 件を更新・${lastResult.removed} 件を削除）` : ""}`
                    : "まだ同期していません"
            }
          >
            <Button
              icon={
                <RefreshCw
                  size={14}
                  className={syncing ? styles.spin : undefined}
                />
              }
              disabled={syncing}
              onClick={() => void useSyncStore.getState().syncNow(true)}
            >
              {syncing ? "同期中…" : "今すぐ同期"}
            </Button>
          </SettingsRow>
        </>
      )}
    </SettingsGroup>
  );
}
