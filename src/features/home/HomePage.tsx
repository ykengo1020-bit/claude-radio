import { Bot, Clock, History, KeyRound, PlayCircle, Sparkles, Tv } from "lucide-react";
import { useNavigate } from "react-router";

import { PageHeader, Section } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { useApiKeyStore } from "@/stores/apiKeyStore";
import styles from "./HomePage.module.css";

function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 5) return "こんばんは";
  if (h < 11) return "おはようございます";
  if (h < 18) return "こんにちは";
  return "こんばんは";
}

export function HomePage() {
  const navigate = useNavigate();
  const statuses = useApiKeyStore((s) => s.statuses);
  const loaded = useApiKeyStore((s) => s.loaded);
  const missing = [
    !statuses.youtube?.configured && "YouTube Data API キー",
    !statuses.claude?.configured && "Claude API キー",
  ].filter(Boolean) as string[];

  return (
    <>
      <PageHeader title={greeting()} subtitle="今日は何を流しますか？" />

      {loaded && missing.length > 0 && (
        <div className={styles.setup}>
          <div className={styles.setupIcon}>
            <KeyRound size={18} />
          </div>
          <div className={styles.setupText}>
            <p className={styles.setupTitle}>はじめに API キーを設定しましょう</p>
            <p className={styles.setupDescription}>未設定: {missing.join("、")}</p>
          </div>
          <Button variant="primary" onClick={() => navigate("/settings")}>
            設定を開く
          </Button>
        </div>
      )}

      <Section title="続きから再生" description="途中まで聴いた動画">
        <EmptyState compact icon={Clock} title="視聴途中の動画はありません" />
      </Section>
      <Section title="登録チャンネルの新着" description="マイチャンネルに追加したチャンネルの最新動画">
        <EmptyState
          compact
          icon={Tv}
          title="まだチャンネルが登録されていません"
          action={<Button onClick={() => navigate("/channels")}>チャンネルを追加</Button>}
        />
      </Section>
      <Section title="未視聴の動画">
        <EmptyState compact icon={PlayCircle} title="未視聴の動画はありません" />
      </Section>
      <Section title="最近再生した動画">
        <EmptyState compact icon={History} title="再生履歴はまだありません" />
      </Section>
      <Section title="AI のおすすめ" description="再生履歴と登録チャンネルから Claude が選びます">
        <EmptyState
          compact
          icon={Sparkles}
          title="おすすめは再生履歴がたまると表示されます"
          action={
            <Button icon={<Bot size={14} />} onClick={() => navigate("/ai")}>
              AI ディレクターに相談
            </Button>
          }
        />
      </Section>
    </>
  );
}
