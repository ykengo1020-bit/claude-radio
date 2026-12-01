import { memo, useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowUp,
  Bot,
  Check,
  CircleAlert,
  Copy,
  Cpu,
  History,
  MessageSquare,
  Pencil,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { useNavigate } from "react-router";

import { IconButton } from "@/components/ui/Button";
import { Markdown } from "@/components/ui/Markdown";
import { Select } from "@/components/ui/Select";
import { VideoRow } from "@/components/video/VideoRow";
import { formatRelative } from "@/lib/format";
import { ipc } from "@/lib/ipc";
import { useSettingsStore } from "@/stores/settingsStore";
import { toast } from "@/stores/toastStore";
import type { AiProviderId } from "@/types/settings";
import type { Video } from "@/types/youtube";
import { useAiStore, type UiMessage } from "./aiStore";
import { modelFor, PROVIDERS, providerInfo } from "./providers";
import styles from "./AiDirectorPage.module.css";

const SUGGESTIONS = [
  { icon: "🎧", text: "今の気分と時間帯に合うものを流して" },
  { icon: "📊", text: "私の最近の視聴傾向を分析して" },
  { icon: "✨", text: "未視聴の中からおすすめを3つ、理由つきで教えて" },
  { icon: "🌙", text: "寝る前に聴けるゆったりしたラジオを流して" },
  { icon: "🎮", text: "Minecraft の雑談配信を探して" },
  { icon: "🎹", text: "東方アレンジを流して" },
];

export function AiDirectorPage() {
  const {
    messages,
    sending,
    streamingText,
    error,
    notice,
    loading,
    init,
    send,
    stop,
    newConversation,
    dismissError,
    regenerate,
    editLast,
  } = useAiStore();
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const [listOpen, setListOpen] = useState(false);

  useEffect(() => {
    void init();
  }, [init]);

  // 一番下を見ているときだけ自動でスクロールする
  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingText, sending]);

  const submit = (value = text) => {
    if (!value.trim() || sending) return;
    setText("");
    stick.current = true;
    void send(value);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const visible = messages.filter(
    (m) => m.role !== "assistant" || m.content.trim() !== "",
  );
  const lastUserKey = [...messages]
    .reverse()
    .find((m) => m.role === "user")?.key;
  const lastAssistantKey = [...messages]
    .reverse()
    .find((m) => m.role === "assistant" && m.content.trim())?.key;

  return (
    <div className={styles.page} data-list={listOpen || undefined}>
      <ConversationList onPicked={() => setListOpen(false)} />

      <div className={styles.chat}>
        <ChatHeader
          onNew={() => void newConversation()}
          onList={() => setListOpen(true)}
        />

        <div
          className={styles.messages}
          ref={listRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          <div className={styles.column}>
            {!loading && visible.length === 0 && <Welcome onPick={submit} />}

            {visible.map((m) =>
              m.role === "user" && editing === m.key ? (
                <EditBox
                  key={m.key}
                  initial={m.content}
                  onCancel={() => setEditing(null)}
                  onSave={(v) => {
                    setEditing(null);
                    void editLast(v);
                  }}
                />
              ) : (
                <MessageView
                  key={m.key}
                  message={m}
                  canEdit={!sending && m.key === lastUserKey}
                  canRegenerate={!sending && m.key === lastAssistantKey}
                  onEdit={() => setEditing(m.key)}
                  onRegenerate={() => void regenerate()}
                />
              ),
            )}

            {sending && streamingText && (
              <div className={styles.assistantRow}>
                <div className={styles.avatar}>
                  <Bot size={15} />
                </div>
                <div className={styles.assistantBody}>
                  <Markdown text={streamingText} />
                  <span className={styles.caret} />
                </div>
              </div>
            )}
            {sending && !streamingText && (
              <div className={styles.thinking}>
                <span className={styles.dot} />
                <span className={styles.dot} />
                <span className={styles.dot} />
              </div>
            )}

            {notice && <p className={styles.notice}>{notice}</p>}
            {error && (
              <div className={styles.error} role="alert">
                <CircleAlert size={16} className={styles.errorIcon} />
                <p className={styles.errorText} data-selectable>
                  {error}
                </p>
                <IconButton label="閉じる" size="sm" onClick={dismissError}>
                  <X size={14} />
                </IconButton>
              </div>
            )}
          </div>
        </div>

        <div className={styles.composerWrap}>
          <div className={styles.composer}>
            <textarea
              ref={inputRef}
              className={styles.input}
              rows={1}
              value={text}
              placeholder={matchMedia("(hover: none)").matches ? "何でも話しかけてください" : "何でも話しかけてください（Enter で送信・Shift+Enter で改行）"}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
              maxLength={4000}
            />
            {sending ? (
              <IconButton label="停止" className={styles.stop} onClick={stop}>
                <Square size={14} fill="currentColor" />
              </IconButton>
            ) : (
              <IconButton
                label="送信"
                className={styles.send}
                onClick={() => submit()}
                disabled={!text.trim()}
              >
                <ArrowUp size={18} />
              </IconButton>
            )}
          </div>
          <DataNotice />
        </div>
      </div>
    </div>
  );
}

function ChatHeader({
  onNew,
  onList,
}: {
  onNew: () => void;
  onList: () => void;
}) {
  const navigate = useNavigate();
  const provider = useSettingsStore((s) => s.settings.aiProvider);
  const aiModels = useSettingsStore((s) => s.settings.aiModels);
  const update = useSettingsStore((s) => s.update);
  const info = providerInfo(provider);
  const model = modelFor(provider, aiModels);
  return (
    <header className={styles.header}>
      <div className={styles.headerTitle}>
        <h1 className={styles.title}>AI ディレクター</h1>
        <p className={styles.subtitle}>
          {info.local ? <Cpu size={13} /> : <Bot size={13} />}
          {info.label}・{model || "モデル未選択"}
        </p>
      </div>
      <Select<AiProviderId>
        label="AI の接続先"
        value={provider}
        options={PROVIDERS.map((p) => ({
          value: p.id,
          label: `${p.label}${p.local ? "（PC内）" : ""}`,
        }))}
        onChange={(v) => update({ aiProvider: v })}
      />
      <IconButton
        label="会話の履歴"
        className={styles.listToggle}
        onClick={onList}
      >
        <History size={17} />
      </IconButton>
      <IconButton label="AI の設定" onClick={() => navigate("/settings")}>
        <Settings2 size={17} />
      </IconButton>
      <IconButton label="新しい会話" onClick={onNew}>
        <Plus size={18} />
      </IconButton>
    </header>
  );
}

function DataNotice() {
  const s = useSettingsStore((st) => st.settings);
  const info = providerInfo(s.aiProvider);
  if (!s.aiUseProfile && !s.aiMemory)
    return (
      <p className={styles.dataNotice}>
        視聴データは AI に渡していません（設定で変更できます）
      </p>
    );
  return (
    <p className={styles.dataNotice}>
      <Sparkles size={11} />
      {s.aiUseProfile ? "あなたの視聴履歴・チャンネル・お気に入り" : ""}
      {s.aiUseProfile && s.aiMemory ? "と" : ""}
      {s.aiMemory ? "覚えた好み" : ""}
      を踏まえて答えます
      {info.local
        ? "（PC の中だけで処理）"
        : `（${info.label} に送信されます）`}
    </p>
  );
}

function ConversationList({ onPicked }: { onPicked: () => void }) {
  const {
    conversations,
    activeId,
    open,
    remove,
    rename,
    newConversation,
    sending,
  } = useAiStore();
  const [renaming, setRenaming] = useState<{
    id: number;
    title: string;
  } | null>(null);

  return (
    <aside className={styles.sidebar}>
      <button
        type="button"
        className={`${styles.textButton} ${styles.listClose}`}
        onClick={onPicked}
      >
        ← 会話に戻る
      </button>
      <button
        type="button"
        className={styles.newButton}
        onClick={() => {
          void newConversation();
          onPicked();
        }}
        disabled={sending}
      >
        <Plus size={15} /> 新しい会話
      </button>
      <div className={styles.convList}>
        {conversations
          .filter((c) => c.messageCount > 0 || c.id === activeId)
          .map((c) => (
            <div
              key={c.id}
              className={styles.conv}
              data-active={c.id === activeId || undefined}
            >
              {renaming?.id === c.id ? (
                <form
                  className={styles.renameForm}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void rename(c.id, renaming.title).then(() =>
                      setRenaming(null),
                    );
                  }}
                >
                  <input
                    className={styles.renameInput}
                    value={renaming.title}
                    autoFocus
                    maxLength={60}
                    onChange={(e) =>
                      setRenaming({ id: c.id, title: e.target.value })
                    }
                    onBlur={() => setRenaming(null)}
                    onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
                  />
                </form>
              ) : (
                <button
                  type="button"
                  className={styles.convButton}
                  onClick={() => {
                    void open(c.id);
                    onPicked();
                  }}
                  disabled={sending}
                >
                  <MessageSquare size={14} className={styles.convIcon} />
                  <span className={styles.convText}>
                    <span className={styles.convTitle}>
                      {c.title || "新しい会話"}
                    </span>
                    <span className={styles.convTime}>
                      {formatRelative(c.updatedAt)}
                    </span>
                  </span>
                </button>
              )}
              {renaming?.id !== c.id && (
                <div className={styles.convActions}>
                  <IconButton
                    label="名前を変更"
                    size="sm"
                    onClick={() => setRenaming({ id: c.id, title: c.title })}
                  >
                    <Pencil size={12} />
                  </IconButton>
                  <IconButton
                    label="削除"
                    size="sm"
                    onClick={() =>
                      window.confirm(
                        `会話「${c.title || "新しい会話"}」を削除しますか？`,
                      ) && void remove(c.id)
                    }
                  >
                    <Trash2 size={12} />
                  </IconButton>
                </div>
              )}
            </div>
          ))}
      </div>
    </aside>
  );
}

function Welcome({ onPick }: { onPick: (t: string) => void }) {
  return (
    <div className={styles.welcome}>
      <div className={styles.welcomeIcon}>
        <Bot size={28} strokeWidth={1.6} />
      </div>
      <p className={styles.welcomeTitle}>何を流しましょうか？</p>
      <p className={styles.welcomeText}>
        あなたの視聴傾向を踏まえて、番組探し・おすすめ・再生の操作から雑談まで何でも話せます。
      </p>
      <div className={styles.suggestions}>
        {SUGGESTIONS.map((s) => (
          <button
            key={s.text}
            type="button"
            className={styles.suggestion}
            onClick={() => onPick(s.text)}
          >
            <span className={styles.suggestionIcon}>{s.icon}</span>
            {s.text}
          </button>
        ))}
      </div>
    </div>
  );
}

function EditBox({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (v: string) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState(initial);
  return (
    <div className={styles.editBox}>
      <textarea
        className={styles.editInput}
        value={v}
        autoFocus
        onChange={(e) => setV(e.target.value)}
        maxLength={4000}
      />
      <div className={styles.editActions}>
        <button type="button" className={styles.textButton} onClick={onCancel}>
          キャンセル
        </button>
        <button
          type="button"
          className={styles.primaryButton}
          disabled={!v.trim()}
          onClick={() => onSave(v)}
        >
          送信
        </button>
      </div>
    </div>
  );
}

interface MessageProps {
  message: UiMessage;
  canEdit: boolean;
  canRegenerate: boolean;
  onEdit: () => void;
  onRegenerate: () => void;
}

const MessageView = memo(function MessageView({
  message: m,
  canEdit,
  canRegenerate,
  onEdit,
  onRegenerate,
}: MessageProps) {
  const [copied, setCopied] = useState(false);
  if (m.role === "tool") return <ToolResult message={m} />;
  if (m.role === "user") {
    return (
      <div className={styles.userRow}>
        {canEdit && (
          <IconButton
            label="書き直す"
            size="sm"
            className={styles.hoverAction}
            onClick={onEdit}
          >
            <Pencil size={13} />
          </IconButton>
        )}
        <p className={styles.userBubble} data-selectable>
          {m.content}
        </p>
      </div>
    );
  }
  const copy = () =>
    void navigator.clipboard
      .writeText(m.content)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => toast.error("コピーできませんでした"));
  return (
    <div className={styles.assistantRow}>
      <div className={styles.avatar}>
        <Bot size={15} />
      </div>
      <div className={styles.assistantBody}>
        <Markdown text={m.content} />
        {m.cancelled && (
          <p className={styles.cancelled}>（途中で止めました）</p>
        )}
        <div className={styles.msgActions}>
          <IconButton
            label={copied ? "コピーしました" : "コピー"}
            size="sm"
            onClick={copy}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </IconButton>
          {canRegenerate && (
            <IconButton label="作り直す" size="sm" onClick={onRegenerate}>
              <RotateCcw size={13} />
            </IconButton>
          )}
          {m.model && <span className={styles.modelTag}>{m.model}</span>}
        </div>
      </div>
    </div>
  );
});

/** ツールの実行結果。動画が含まれていればカードで出す */
function ToolResult({ message: m }: { message: UiMessage }) {
  const [videos, setVideos] = useState<Video[] | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let ids: string[] = [];
    try {
      const data = JSON.parse(m.content) as {
        videos?: { id: string }[];
        history?: { id: string }[];
      };
      const list = data.videos ?? data.history ?? [];
      ids = list.map((v) => v.id).filter(Boolean);
    } catch {
      /* 動画なし */
    }
    if (!ids.length) return;
    let alive = true;
    ipc
      .videosGet(ids)
      .then((v) => alive && setVideos(v))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [m.content]);

  const shown = videos ? (expanded ? videos : videos.slice(0, 4)) : [];
  return (
    <div className={styles.toolBlock}>
      <div className={styles.tool} data-failed={m.ok === false || undefined}>
        <Wrench size={12} />
        <span>{m.summary ?? m.toolName}</span>
      </div>
      {shown.length > 0 && (
        <div className={styles.toolVideos}>
          {shown.map((v) => (
            <VideoRow key={v.id} video={v} compact />
          ))}
          {videos && videos.length > 4 && (
            <button
              type="button"
              className={styles.textButton}
              onClick={() => setExpanded((x) => !x)}
            >
              {expanded ? "閉じる" : `ほか ${videos.length - 4} 件を表示`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
