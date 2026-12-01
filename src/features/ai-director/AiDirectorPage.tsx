import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUp, Bot, CircleAlert, Cpu, Plus, Settings2, Wrench, X } from "lucide-react";
import { useNavigate } from "react-router";

import { Button, IconButton } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { useSettingsStore } from "@/stores/settingsStore";
import type { AiProviderId } from "@/types/settings";
import { useAiStore, type UiMessage } from "./aiStore";
import { modelFor, PROVIDERS, providerInfo } from "./providers";
import styles from "./AiDirectorPage.module.css";

const EXAMPLES = ["Minecraft の雑談配信を探して", "東方の音楽を流して", "30 分以上のゲーム実況を探して", "落ち着いたラジオを流して", "この動画は後で聴きたい", "次は音楽にして"];

export function AiDirectorPage() {
  const navigate = useNavigate();
  const { messages, sending, error, notice, loading, load, send, newConversation, dismissError } = useAiStore();
  const provider = useSettingsStore((s) => s.settings.aiProvider);
  const aiModels = useSettingsStore((s) => s.settings.aiModels);
  const update = useSettingsStore((s) => s.update);
  const [text, setText] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages.length, sending]);

  const info = providerInfo(provider);
  const model = modelFor(provider, aiModels);

  const submit = (value = text) => {
    if (!value.trim() || sending) return;
    setText("");
    void send(value);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const visible = messages.filter((m) => m.role !== "assistant" || m.content.trim() !== "");

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>AI ディレクター</h1>
          <p className={styles.subtitle}>
            {info.local ? <Cpu size={13} /> : <Bot size={13} />}
            {info.label} ・ {model || "モデル未選択"}
          </p>
        </div>
        <div className={styles.headerActions}>
          <Select<AiProviderId>
            label="AI の接続先"
            value={provider}
            options={PROVIDERS.map((p) => ({ value: p.id, label: `${p.label}${p.local ? "（PC内）" : ""}` }))}
            onChange={(v) => update({ aiProvider: v })}
          />
          <IconButton label="AI の設定" onClick={() => navigate("/settings")}>
            <Settings2 size={17} />
          </IconButton>
          <Button icon={<Plus size={14} />} onClick={() => void newConversation()} disabled={sending || messages.length === 0}>
            新しい会話
          </Button>
        </div>
      </header>

      <div className={styles.messages} ref={listRef}>
        {!loading && visible.length === 0 && (
          <div className={styles.welcome}>
            <div className={styles.welcomeIcon}>
              <Bot size={26} strokeWidth={1.6} />
            </div>
            <p className={styles.welcomeTitle}>何を流しましょうか？</p>
            <p className={styles.welcomeText}>
              話しかけるだけで、番組探し・再生・ラジオの選局・キューの操作を任せられます。
            </p>
            <div className={styles.examples}>
              {EXAMPLES.map((e) => (
                <button key={e} type="button" className={styles.example} onClick={() => submit(e)}>
                  {e}
                </button>
              ))}
            </div>
          </div>
        )}

        {visible.map((m) => (
          <MessageView key={m.key} message={m} />
        ))}

        {sending && (
          <div className={styles.thinking}>
            <span className={styles.dot} />
            <span className={styles.dot} />
            <span className={styles.dot} />
            <span className={styles.thinkingText}>
              {info.label} が考えています{info.local ? "（初回はモデルの読み込みに時間がかかります）" : ""}
            </span>
          </div>
        )}

        {notice && <p className={styles.notice}>{notice}</p>}

        {error && (
          <div className={styles.error} role="alert">
            <CircleAlert size={16} className={styles.errorIcon} />
            <p className={styles.errorText} data-selectable>
              {error}
            </p>
            <button type="button" className={styles.errorClose} aria-label="閉じる" onClick={dismissError}>
              <X size={14} />
            </button>
          </div>
        )}
      </div>

      <div className={styles.composer}>
        <textarea
          ref={inputRef}
          className={styles.input}
          rows={1}
          value={text}
          placeholder="AI ディレクターに話しかける（Enter で送信、Shift+Enter で改行）"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          maxLength={2000}
        />
        <IconButton label="送信" className={styles.send} onClick={() => submit()} disabled={sending || !text.trim()}>
          <ArrowUp size={18} />
        </IconButton>
      </div>
    </div>
  );
}

function MessageView({ message: m }: { message: UiMessage }) {
  if (m.role === "tool") {
    return (
      <div className={styles.tool} data-failed={m.ok === false || undefined}>
        <Wrench size={12} />
        <span>{m.summary ?? m.toolName}</span>
      </div>
    );
  }
  if (m.role === "user") {
    return (
      <div className={styles.userRow}>
        <p className={styles.userBubble} data-selectable>
          {m.content}
        </p>
      </div>
    );
  }
  return (
    <div className={styles.assistantRow}>
      <div className={styles.avatar}>
        <Bot size={15} />
      </div>
      <p className={styles.assistantText} data-selectable>
        {m.content}
      </p>
    </div>
  );
}
