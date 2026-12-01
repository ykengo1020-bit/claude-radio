import type { ReactNode } from "react";

import styles from "./PageHeader.module.css";

interface Props {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}

export function PageHeader({ title, subtitle, actions }: Props) {
  return (
    <header className={styles.header}>
      <div>
        <h1 className={styles.title}>{title}</h1>
        {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
      </div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </header>
  );
}

interface SectionProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}

/** 画面内のひとまとまり（「最近再生した動画」など） */
export function Section({
  title,
  description,
  actions,
  children,
}: SectionProps) {
  return (
    <section className={styles.section}>
      <div className={styles.sectionHead}>
        <div>
          <h2 className={styles.sectionTitle}>{title}</h2>
          {description && (
            <p className={styles.sectionDescription}>{description}</p>
          )}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
