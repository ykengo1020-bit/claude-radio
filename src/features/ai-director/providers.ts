import type { AiProviderId, SecretKind } from "@/types/settings";

export interface ProviderInfo {
  id: AiProviderId;
  label: string;
  /** 一覧で見出しの横に出す短い説明 */
  tagline: string;
  local: boolean;
  /** 必要な API キー（ローカルは null） */
  keyKind: SecretKind | null;
  keyOptional?: boolean;
  keyPlaceholder?: string;
  /** キーの取得ページ／ダウンロードページ */
  helpUrl: string;
  helpLabel: string;
  defaultModel: string;
  /** モデル候補（一覧取得できないときの補助） */
  suggestedModels: string[];
  note?: string;
}

/** src-tauri/src/ai/mod.rs の PROVIDERS と同じ並び・既定モデル */
export const PROVIDERS: ProviderInfo[] = [
  {
    id: "ollama",
    label: "Ollama",
    tagline: "PC の中で動作・無料・回数制限なし",
    local: true,
    keyKind: null,
    helpUrl: "https://ollama.com/download",
    helpLabel: "Ollama をダウンロード",
    defaultModel: "qwen3:8b",
    suggestedModels: ["qwen3:8b", "qwen3:4b", "qwen3:14b"],
    note: "会話の内容は PC の外に送られません。AI が動いている間は GPU を使います。",
  },
  {
    id: "lmstudio",
    label: "LM Studio",
    tagline: "PC の中で動作・無料",
    local: true,
    keyKind: null,
    helpUrl: "https://lmstudio.ai/",
    helpLabel: "LM Studio をダウンロード",
    defaultModel: "",
    suggestedModels: [],
    note: "LM Studio で「Developer」→ サーバーを開始し、モデルを読み込んでから使います。",
  },
  {
    id: "claude",
    label: "Claude",
    tagline: "Anthropic・従量課金",
    local: false,
    keyKind: "claude",
    keyPlaceholder: "sk-ant-...",
    helpUrl: "https://console.anthropic.com/settings/keys",
    helpLabel: "キーの取得方法",
    defaultModel: "claude-haiku-5-5",
    suggestedModels: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
  },
  {
    id: "gemini",
    label: "Gemini",
    tagline: "Google・無料枠あり",
    local: false,
    keyKind: "gemini",
    keyPlaceholder: "AIza...",
    helpUrl: "https://aistudio.google.com/apikey",
    helpLabel: "キーの取得方法",
    defaultModel: "gemini-flash-latest",
    suggestedModels: ["gemini-flash-latest", "gemini-flash-lite-latest"],
    note: "Google AI Studio の利用条件（年齢など）を満たす必要があります。",
  },
  {
    id: "groq",
    label: "Groq",
    tagline: "高速・無料プランあり",
    local: false,
    keyKind: "groq",
    keyPlaceholder: "gsk_...",
    helpUrl: "https://console.groq.com/keys",
    helpLabel: "キーの取得方法",
    defaultModel: "openai/gpt-oss-120b",
    suggestedModels: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    tagline: "多数のモデル・無料モデルあり",
    local: false,
    keyKind: "openrouter",
    keyPlaceholder: "sk-or-...",
    helpUrl: "https://openrouter.ai/keys",
    helpLabel: "キーの取得方法",
    defaultModel: "openrouter/free",
    suggestedModels: ["openrouter/free"],
    note: "無料モデル（:free）は 1 日の回数制限が厳しめです。",
  },
  {
    id: "openai",
    label: "OpenAI",
    tagline: "従量課金",
    local: false,
    keyKind: "openai",
    keyPlaceholder: "sk-...",
    helpUrl: "https://platform.openai.com/api-keys",
    helpLabel: "キーの取得方法",
    defaultModel: "gpt-5-mini",
    suggestedModels: [],
  },
  {
    id: "custom",
    label: "カスタム",
    tagline: "OpenAI 互換の接続先",
    local: false,
    keyKind: "custom",
    keyOptional: true,
    keyPlaceholder: "（不要なら空欄）",
    helpUrl: "https://platform.openai.com/docs/api-reference/chat",
    helpLabel: "OpenAI 互換 API について",
    defaultModel: "",
    suggestedModels: [],
    note: "llama.cpp サーバーや vLLM など、/v1/chat/completions に対応した接続先を使えます。",
  },
];

export function providerInfo(id: AiProviderId): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0]!;
}

export function modelFor(id: AiProviderId, models: Partial<Record<AiProviderId, string>>): string {
  const m = models[id]?.trim();
  return m ? m : providerInfo(id).defaultModel;
}
