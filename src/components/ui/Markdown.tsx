import { memo, useMemo, type MouseEvent } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";

import { errorMessage } from "@/lib/errors";
import { openExternal } from "@/lib/ipc";
import { toast } from "@/stores/toastStore";
import styles from "./Markdown.module.css";

marked.setOptions({ gfm: true, breaks: true });

/** AI の返事などのマークダウンを安全に表示する（HTML は除去、リンクは既定のブラウザで開く） */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useMemo(() => {
    const raw = marked.parse(text, { async: false });
    return DOMPurify.sanitize(raw, {
      ALLOWED_TAGS: ["p", "br", "strong", "em", "del", "code", "pre", "ul", "ol", "li", "blockquote", "a", "h1", "h2", "h3", "h4", "hr", "table", "thead", "tbody", "tr", "th", "td"],
      ALLOWED_ATTR: ["href"],
    });
  }, [text]);

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href") ?? "";
    if (href.startsWith("https://")) void openExternal(href).catch((err) => toast.error(errorMessage(err)));
  };

  return <div className={styles.md} data-selectable onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
});
