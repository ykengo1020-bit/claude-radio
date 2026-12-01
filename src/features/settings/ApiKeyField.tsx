import { useEffect, useState, type FormEvent } from "react";
import { Check, Eye, EyeOff, KeyRound } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { errorMessage } from "@/lib/errors";
import { ipc, openExternal } from "@/lib/ipc";
import { useApiKeyStore } from "@/stores/apiKeyStore";
import { toast } from "@/stores/toastStore";
import type { SecretKind } from "@/types/settings";
import styles from "./SettingsPage.module.css";

interface Props {
  kind: SecretKind;
  title: string;
  description: string;
  placeholder: string;
  helpUrl: string;
}

export function ApiKeyField({ kind, title, description, placeholder, helpUrl }: Props) {
  const status = useApiKeyStore((s) => s.statuses[kind]);
  const setStatus = useApiKeyStore((s) => s.setStatus);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!editing) {
      setValue("");
      setReveal(false);
    }
  }, [editing]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      setStatus(await ipc.setApiKey(kind, value));
      setEditing(false);
      toast.success(`${title}を保存しました`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`${title}を削除しますか？`)) return;
    setBusy(true);
    try {
      setStatus(await ipc.deleteApiKey(kind));
      toast.info(`${title}を削除しました`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.row}>
      <div className={styles.rowText}>
        <p className={styles.rowLabel}>
          {title}
          {status?.configured ? (
            <span className={styles.badgeOk}>
              <Check size={11} strokeWidth={3} /> 設定済み {status.hint}
            </span>
          ) : (
            <span className={styles.badgeMissing}>未設定</span>
          )}
        </p>
        <p className={styles.rowDescription}>
          {description}・
          <button
            type="button"
            className={styles.link}
            onClick={() => openExternal(helpUrl).catch((e) => toast.error(errorMessage(e)))}
          >
            キーの取得方法
          </button>
        </p>

        {editing && (
          <form className={styles.keyForm} onSubmit={save}>
            <div className={styles.keyInputWrap}>
              <KeyRound size={14} className={styles.keyIcon} aria-hidden />
              <input
                className={styles.keyInput}
                type={reveal ? "text" : "password"}
                value={value}
                placeholder={placeholder}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                aria-label={title}
                onChange={(e) => setValue(e.target.value)}
              />
              <button
                type="button"
                className={styles.reveal}
                aria-label={reveal ? "隠す" : "表示する"}
                onClick={() => setReveal((r) => !r)}
              >
                {reveal ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            <Button type="submit" variant="primary" loading={busy} disabled={value.trim() === ""}>
              保存
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)} disabled={busy}>
              キャンセル
            </Button>
          </form>
        )}
      </div>

      {!editing && (
        <div className={styles.rowControl}>
          {status?.configured && (
            <Button variant="ghost" onClick={remove} disabled={busy}>
              削除
            </Button>
          )}
          <Button onClick={() => setEditing(true)} disabled={busy}>
            {status?.configured ? "変更" : "設定"}
          </Button>
        </div>
      )}
    </div>
  );
}
