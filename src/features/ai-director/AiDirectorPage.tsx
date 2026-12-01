import { Bot } from "lucide-react";
import { useNavigate } from "react-router";

import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { useApiKeyStore } from "@/stores/apiKeyStore";
import styles from "./AiDirectorPage.module.css";

const EXAMPLES = ["Minecraft の雑談配信を探して", "東方の音楽を流して", "もう少し落ち着いた動画がいい", "このチャンネルの動画だけ流して"];

export function AiDirectorPage() {
  const navigate = useNavigate();
  const configured = useApiKeyStore((s) => s.statuses.claude?.configured ?? false);
  return (
    <>
      <PageHeader title="AI ディレクター" subtitle="Claude に選局やキューの操作を任せられます" />
      <EmptyState
        icon={Bot}
        title="こんなふうに話しかけられます"
        description={
          <span className={styles.examples}>
            {EXAMPLES.map((e) => (
              <span key={e} className={styles.example}>
                {e}
              </span>
            ))}
          </span>
        }
        action={
          configured ? (
            <p className={styles.note}>チャットは Phase 6 で有効になります</p>
          ) : (
            <Button variant="primary" onClick={() => navigate("/settings")}>
              Claude API キーを設定
            </Button>
          )
        }
      />
    </>
  );
}
