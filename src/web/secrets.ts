/**
 * Web 版の API キー置き場。この端末のブラウザ（このアプリのページ）の中だけに保存し、
 * Google ドライブの同期にも含めない。
 */
import { AppError } from "@/lib/errors";
import type { SecretKind, SecretStatus } from "@/types/settings";

export const ALL_KINDS: SecretKind[] = [
  "youtube",
  "claude",
  "gemini",
  "groq",
  "openrouter",
  "openai",
  "custom",
];
const PREFIX = "claude-radio-key:";

const LABEL: Record<SecretKind, string> = {
  youtube: "YouTube API キー",
  claude: "Claude API キー",
  gemini: "Gemini API キー",
  groq: "Groq API キー",
  openrouter: "OpenRouter API キー",
  openai: "OpenAI API キー",
  custom: "カスタム接続先の API キー",
};

export function getSecret(kind: SecretKind): string | null {
  try {
    return localStorage.getItem(PREFIX + kind);
  } catch {
    return null;
  }
}

export function setSecret(kind: SecretKind, value: string) {
  const v = value.trim();
  if (!v) throw new AppError("validation", `${LABEL[kind]} を入力してください`);
  if (v.length > 512 || /\s/.test(v))
    throw new AppError("validation", `${LABEL[kind]} の形式が正しくありません`);
  try {
    localStorage.setItem(PREFIX + kind, v);
  } catch {
    throw new AppError(
      "secret",
      "この端末に保存できませんでした（プライベートブラウズでは保存できません）",
    );
  }
}

export function deleteSecret(kind: SecretKind) {
  try {
    localStorage.removeItem(PREFIX + kind);
  } catch {
    /* noop */
  }
}

export function secretStatus(kind: SecretKind): SecretStatus {
  const v = getSecret(kind);
  return { kind, configured: !!v, hint: v ? `••••${v.slice(-4)}` : null };
}
