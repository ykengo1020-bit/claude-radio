import { Bot, Layers, Radio, Shuffle, Tv } from "lucide-react";

import { PageHeader, Section } from "@/components/layout/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import styles from "./RadioPage.module.css";

const STATIONS = [
  { icon: Tv, title: "登録チャンネル ラジオ", description: "マイチャンネルの動画だけを連続再生" },
  { icon: Layers, title: "カテゴリー ラジオ", description: "「作業用」「雑談」などカテゴリーごとに選局" },
  { icon: Shuffle, title: "ジャンル ラジオ", description: "音楽・ゲーム・ニュースなどのジャンルから" },
  { icon: Bot, title: "AI 選局ラジオ", description: "Claude があなたの好みで次を選ぶ" },
];

export function RadioPage() {
  return (
    <>
      <PageHeader title="ラジオ" subtitle="条件を決めて、あとは流しっぱなしに" />
      <Section title="ステーション">
        <div className={styles.grid}>
          {STATIONS.map(({ icon: Icon, title, description }) => (
            <div key={title} className={styles.station} aria-disabled>
              <div className={styles.stationIcon}>
                <Icon size={20} />
              </div>
              <p className={styles.stationTitle}>{title}</p>
              <p className={styles.stationDescription}>{description}</p>
            </div>
          ))}
        </div>
        <p className={styles.note}>ステーションは Phase 3〜6 で順に有効になります。</p>
      </Section>
      <Section title="カスタムラジオ局">
        <EmptyState compact icon={Radio} title="カスタムラジオ局はまだありません" description="対象チャンネル・除外条件・シャッフルを組み合わせて自分だけの局を作れます。" />
      </Section>
    </>
  );
}
