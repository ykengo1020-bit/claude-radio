/**
 * src-tauri/src/ai の TypeScript 版（Web 版用）。ブラウザから AI の API を直接呼ぶ。
 * PC の中で動く AI（Ollama・LM Studio）は、https のページからは基本的につながらない。
 */
import { AppError } from "@/lib/errors";
import type {
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ToolCall,
  ToolDef,
} from "@/types/ai";
import type { AiProviderId, AppSettings, SecretKind } from "@/types/settings";
import { getSecret } from "./secrets";

type Kind = "anthropic" | "openai";
interface Def {
  id: string;
  kind: Kind;
  baseUrl: string | null;
  defaultModel: string;
  secret: SecretKind | null;
  keyOptional: boolean;
}

const PROVIDERS: Def[] = [
  {
    id: "ollama",
    kind: "openai",
    baseUrl: null,
    defaultModel: "qwen3:8b",
    secret: null,
    keyOptional: true,
  },
  {
    id: "lmstudio",
    kind: "openai",
    baseUrl: null,
    defaultModel: "",
    secret: null,
    keyOptional: true,
  },
  {
    id: "claude",
    kind: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-haiku-5-5",
    secret: "claude",
    keyOptional: false,
  },
  {
    id: "gemini",
    kind: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-flash-latest",
    secret: "gemini",
    keyOptional: false,
  },
  {
    id: "groq",
    kind: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "openai/gpt-oss-120b",
    secret: "groq",
    keyOptional: false,
  },
  {
    id: "openrouter",
    kind: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openrouter/free",
    secret: "openrouter",
    keyOptional: false,
  },
  {
    id: "openai",
    kind: "openai",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-5-mini",
    secret: "openai",
    keyOptional: false,
  },
  {
    id: "custom",
    kind: "openai",
    baseUrl: null,
    defaultModel: "",
    secret: "custom",
    keyOptional: true,
  },
];

const LABELS: Record<string, string> = {
  claude: "Claude API キー",
  gemini: "Gemini API キー",
  groq: "Groq API キー",
  openrouter: "OpenRouter API キー",
  openai: "OpenAI API キー",
  custom: "カスタム接続先の API キー",
};

export interface Resolved {
  def: Def;
  baseUrl: string;
  model: string;
  apiKey: string | null;
}

export function resolve(s: AppSettings, providerId?: string | null): Resolved {
  const id = providerId || s.aiProvider;
  const def = PROVIDERS.find((p) => p.id === id);
  if (!def) throw new AppError("validation", `不明な接続先です: ${id}`);
  let baseUrl: string;
  if (def.id === "ollama") baseUrl = `${s.ollamaUrl.replace(/\/+$/, "")}/v1`;
  else if (def.id === "lmstudio")
    baseUrl = `${s.lmstudioUrl.replace(/\/+$/, "")}/v1`;
  else if (def.id === "custom") {
    if (!s.customBaseUrl)
      throw new AppError(
        "validation",
        "カスタム接続先のアドレスを設定してください",
      );
    baseUrl = s.customBaseUrl.replace(/\/+$/, "");
  } else baseUrl = def.baseUrl ?? "";
  const m = (s.aiModels as Record<string, string | undefined>)[def.id];
  const model = m && m.trim() ? m : def.defaultModel;
  let apiKey: string | null = null;
  if (def.secret) {
    apiKey = getSecret(def.secret);
    if (!apiKey && !def.keyOptional)
      throw new AppError(
        "validation",
        `${LABELS[def.secret]} が未設定です。設定画面から登録してください`,
      );
  }
  return { def, baseUrl, model, apiKey };
}

const isLocal = (r: Resolved) =>
  r.def.id === "ollama" || r.def.id === "lmstudio";

function networkError(e: unknown, r: Resolved): AppError {
  if (e instanceof DOMException && e.name === "AbortError")
    return new AppError("cancelled", "止めました");
  if (e instanceof DOMException && e.name === "TimeoutError")
    return new AppError(
      "api",
      "AI の応答がタイムアウトしました。しばらくしてからもう一度お試しください",
    );
  if (isLocal(r)) {
    const app = r.def.id === "ollama" ? "Ollama" : "LM Studio";
    return new AppError(
      "api",
      `${app} に接続できません。iPhone・iPad の Web 版からは PC の中の AI に基本的につながりません。設定で Gemini（無料枠あり）などに切り替えてください`,
    );
  }
  return new AppError(
    "api",
    "AI サーバーに接続できません。インターネット接続を確認してください",
  );
}

function extractError(body: string): string {
  try {
    const v = JSON.parse(body) as Record<string, unknown>;
    const e = v.error as Record<string, unknown> | string | undefined;
    const c = [
      typeof e === "object" ? e?.message : e,
      v.message,
      (v as unknown as { error?: { message?: string } }[])[0]?.error?.message,
    ];
    const f = c.find((x) => typeof x === "string");
    return typeof f === "string" ? f : "";
  } catch {
    return body.trim().slice(0, 300);
  }
}

function statusError(status: number, body: string, r: Resolved): AppError {
  const detail = extractError(body);
  let msg: string;
  if (status === 400 && detail.toLowerCase().includes("model"))
    msg = `モデル「${r.model}」を使えません`;
  else if (status === 401 || status === 403)
    msg = "API キーが正しくないか、この機能を使う権限がありません";
  else if (status === 402) msg = "クレジット残高が足りません";
  else if (status === 404)
    msg = `モデル「${r.model}」が見つかりません。モデル名を確認してください`;
  else if (status === 429)
    msg =
      "利用回数の上限に達しました。しばらく待つか、別の接続先に切り替えてください";
  else if (status >= 500)
    msg =
      "AI サーバー側でエラーが発生しました。しばらくしてからもう一度お試しください";
  else msg = `AI からエラーが返されました（${status}）`;
  return new AppError(
    "api",
    detail ? `${msg}\n詳細: ${detail.slice(0, 300)}` : msg,
  );
}

const looksLikeNoToolSupport = (m: string) =>
  /does not support tools|tool use is not supported|tools are not supported|no endpoints found that support tool/i.test(
    m,
  );

let callN = 0;
const newCallId = () => `call_${Date.now()}_${callN++}`;

export function stripThinking(text: string): string {
  let out = "";
  let rest = text;
  for (;;) {
    const i = rest.indexOf("<think>");
    if (i < 0) break;
    out += rest.slice(0, i);
    const j = rest.indexOf("</think>", i);
    if (j < 0) {
      rest = "";
      break;
    }
    rest = rest.slice(j + "</think>".length);
  }
  return (out + rest).trim();
}

/** 文字が届くたびに <think>…</think> を取り除く */
class ThinkFilter {
  private buf = "";
  private inThink = false;
  push(chunk: string): string {
    this.buf += chunk;
    let out = "";
    for (;;) {
      if (this.inThink) {
        const j = this.buf.indexOf("</think>");
        if (j < 0) {
          this.buf = this.buf.slice(-8);
          return out;
        }
        this.buf = this.buf.slice(j + 8);
        this.inThink = false;
      } else {
        const i = this.buf.indexOf("<think>");
        if (i < 0) {
          // タグの途中で切れている可能性があるぶんは残す
          const keep = Math.min(this.buf.length, 6);
          const tail = this.buf.slice(-keep);
          const partial = [...Array(keep).keys()].some((k) =>
            "<think>".startsWith(tail.slice(k)),
          );
          const cut = partial ? this.buf.length - keep : this.buf.length;
          out += this.buf.slice(0, cut);
          this.buf = this.buf.slice(cut);
          return out;
        }
        out += this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 7);
        this.inThink = true;
      }
    }
  }
  flush(): string {
    const r = this.inThink ? "" : this.buf;
    this.buf = "";
    return r;
  }
}

// ── OpenAI 互換 ───────────────────────────────────────

function oaMessages(messages: ChatMessage[], withTools: boolean): unknown[] {
  const out: unknown[] = [];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.role === "assistant") {
      if (withTools && m.toolCalls?.length) {
        out.push({
          role: "assistant",
          content: m.content || null,
          tool_calls: m.toolCalls.map((c) => ({
            id: c.id,
            type: "function",
            function: {
              name: c.name,
              arguments: JSON.stringify(c.arguments ?? {}),
            },
          })),
        });
      } else if (m.content.trim())
        out.push({ role: "assistant", content: m.content });
    } else if (withTools)
      out.push({
        role: "tool",
        tool_call_id: m.toolCallId ?? "",
        content: m.content,
      });
    else
      out.push({
        role: "user",
        content: `（操作「${m.toolName ?? ""}」の結果: ${m.content}）`,
      });
  }
  return out;
}

const oaTools = (tools: ToolDef[]) =>
  tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

function parseArgs(a: unknown): Record<string, unknown> {
  if (typeof a === "string") {
    try {
      const v = JSON.parse(a) as unknown;
      return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return a && typeof a === "object" ? (a as Record<string, unknown>) : {};
}

async function post(
  r: Resolved,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (r.def.kind === "anthropic") {
    headers["x-api-key"] = r.apiKey ?? "";
    headers["anthropic-version"] = "2023-06-01";
    headers["anthropic-dangerous-direct-browser-access"] = "true";
  } else if (r.apiKey) headers.authorization = `Bearer ${r.apiKey}`;
  if (r.def.id === "openrouter") headers["X-Title"] = "Stream Player";
  try {
    return await fetch(`${r.baseUrl}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(300_000),
    });
  } catch (e) {
    throw networkError(e, r);
  }
}

async function* sseData(res: Response): AsyncGenerator<string> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  if (buf.startsWith("data:")) yield buf.slice(5).trim();
}

async function openaiChat(
  r: Resolved,
  req: ChatRequest,
  withTools: boolean,
  onDelta: ((t: string) => void) | null,
  signal?: AbortSignal,
): Promise<ChatMessage> {
  const body: Record<string, unknown> = {
    model: r.model,
    messages: [
      { role: "system", content: req.system },
      ...oaMessages(req.messages, withTools),
    ],
    stream: !!onDelta,
  };
  if (withTools) body.tools = oaTools(req.tools);
  const res = await post(r, "/chat/completions", body, signal);
  if (!res.ok) throw statusError(res.status, await res.text(), r);

  if (!onDelta) {
    const v = (await res.json()) as {
      error?: { message?: string };
      choices?: { message?: Record<string, unknown> }[];
    };
    if (v.error)
      throw new AppError(
        "api",
        `AI からエラーが返されました: ${v.error.message ?? "不明なエラー"}`,
      );
    const msg = v.choices?.[0]?.message;
    if (!msg) throw new AppError("api", "AI から空の応答が返されました");
    const calls = (
      (msg.tool_calls as
        | { id?: string; function?: { name?: string; arguments?: unknown } }[]
        | undefined) ?? []
    ).flatMap((c): ToolCall[] =>
      c.function?.name
        ? [
            {
              id: c.id || newCallId(),
              name: c.function.name,
              arguments: parseArgs(c.function.arguments),
            },
          ]
        : [],
    );
    return {
      role: "assistant",
      content: stripThinking(
        typeof msg.content === "string" ? msg.content : "",
      ),
      toolCalls: calls,
    };
  }

  const filter = new ThinkFilter();
  let text = "";
  const calls: { id: string; name: string; args: string }[] = [];
  try {
    for await (const d of sseData(res)) {
      if (!d || d === "[DONE]") continue;
      let v: {
        error?: { message?: string };
        choices?: { delta?: Record<string, unknown> }[];
      };
      try {
        v = JSON.parse(d) as typeof v;
      } catch {
        continue;
      }
      if (v.error)
        throw new AppError(
          "api",
          `AI からエラーが返されました: ${v.error.message ?? "不明なエラー"}`,
        );
      const delta = v.choices?.[0]?.delta;
      if (!delta) continue;
      if (typeof delta.content === "string" && delta.content) {
        const t = filter.push(delta.content);
        if (t) {
          text += t;
          onDelta(t);
        }
      }
      for (const tc of (delta.tool_calls as
        | {
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }[]
        | undefined) ?? []) {
        const i = tc.index ?? calls.length;
        const c = (calls[i] ??= { id: "", name: "", args: "" });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw networkError(e, r);
  }
  const rest = filter.flush();
  if (rest) {
    text += rest;
    onDelta(rest);
  }
  return {
    role: "assistant",
    content: text.trim(),
    toolCalls: calls
      .filter((c) => c?.name)
      .map((c) => ({
        id: c.id || newCallId(),
        name: c.name,
        arguments: parseArgs(c.args),
      })),
  };
}

// ── Anthropic ────────────────────────────────────────

function anthropicBody(r: Resolved, req: ChatRequest, stream: boolean) {
  const out: { role: string; content: unknown[] }[] = [];
  for (const m of req.messages) {
    let role: string;
    let blocks: unknown[];
    if (m.role === "user") {
      role = "user";
      blocks = [{ type: "text", text: m.content }];
    } else if (m.role === "assistant") {
      role = "assistant";
      blocks = [];
      if (m.content.trim()) blocks.push({ type: "text", text: m.content });
      for (const c of m.toolCalls ?? [])
        blocks.push({
          type: "tool_use",
          id: c.id,
          name: c.name,
          input: c.arguments ?? {},
        });
      if (!blocks.length) continue;
    } else {
      role = "user";
      blocks = [
        {
          type: "tool_result",
          tool_use_id: m.toolCallId ?? "",
          content: m.content,
        },
      ];
    }
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  }
  const body: Record<string, unknown> = {
    model: r.model,
    max_tokens: 2048,
    system: req.system,
    messages: out,
    stream,
  };
  if (req.tools.length)
    body.tools = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  return body;
}

async function anthropicChat(
  r: Resolved,
  req: ChatRequest,
  onDelta: ((t: string) => void) | null,
  signal?: AbortSignal,
): Promise<ChatMessage> {
  const res = await post(
    r,
    "/messages",
    anthropicBody(r, req, !!onDelta),
    signal,
  );
  if (!res.ok) throw statusError(res.status, await res.text(), r);
  if (!onDelta) {
    const v = (await res.json()) as {
      content?: {
        type: string;
        text?: string;
        id?: string;
        name?: string;
        input?: unknown;
      }[];
    };
    let text = "";
    const calls: ToolCall[] = [];
    for (const b of v.content ?? []) {
      if (b.type === "text") text += b.text ?? "";
      else if (b.type === "tool_use")
        calls.push({
          id: b.id ?? newCallId(),
          name: b.name ?? "",
          arguments: parseArgs(b.input),
        });
    }
    return { role: "assistant", content: text.trim(), toolCalls: calls };
  }
  let text = "";
  const blocks: Record<number, { id: string; name: string; json: string }> = {};
  try {
    for await (const d of sseData(res)) {
      let v: {
        type?: string;
        index?: number;
        content_block?: { type?: string; id?: string; name?: string };
        delta?: { type?: string; text?: string; partial_json?: string };
        error?: { message?: string };
      };
      try {
        v = JSON.parse(d) as typeof v;
      } catch {
        continue;
      }
      if (v.type === "error")
        throw new AppError(
          "api",
          `AI からエラーが返されました: ${v.error?.message ?? "不明なエラー"}`,
        );
      if (
        v.type === "content_block_start" &&
        v.content_block?.type === "tool_use"
      ) {
        blocks[v.index ?? 0] = {
          id: v.content_block.id ?? newCallId(),
          name: v.content_block.name ?? "",
          json: "",
        };
      } else if (v.type === "content_block_delta") {
        if (v.delta?.type === "text_delta" && v.delta.text) {
          text += v.delta.text;
          onDelta(v.delta.text);
        } else if (v.delta?.type === "input_json_delta") {
          const b = blocks[v.index ?? 0];
          if (b) b.json += v.delta.partial_json ?? "";
        }
      }
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw networkError(e, r);
  }
  return {
    role: "assistant",
    content: text.trim(),
    toolCalls: Object.values(blocks).map((b) => ({
      id: b.id,
      name: b.name,
      arguments: parseArgs(b.json || "{}"),
    })),
  };
}

// ── 公開関数 ──────────────────────────────────────────

const controllers = new Map<string, AbortController>();

export function cancel(requestId: string) {
  controllers.get(requestId)?.abort();
}

export async function chat(
  r: Resolved,
  req: ChatRequest,
  onDelta: ((t: string) => void) | null = null,
  requestId?: string,
): Promise<ChatResponse> {
  if (!r.model.trim())
    throw new AppError("validation", "モデルを選んでください（設定 → AI）");
  const ctrl = new AbortController();
  if (requestId) controllers.set(requestId, ctrl);
  const base = {
    provider: r.def.id as AiProviderId,
    model: r.model,
    cancelled: false,
  };
  let streamed = "";
  const delta = onDelta
    ? (t: string) => {
        streamed += t;
        onDelta(t);
      }
    : null;
  try {
    if (r.def.kind === "anthropic")
      return {
        ...base,
        message: await anthropicChat(r, req, delta, ctrl.signal),
        toolsUnsupported: false,
      };
    try {
      return {
        ...base,
        message: await openaiChat(
          r,
          req,
          req.tools.length > 0,
          delta,
          ctrl.signal,
        ),
        toolsUnsupported: false,
      };
    } catch (e) {
      if (
        req.tools.length &&
        e instanceof AppError &&
        looksLikeNoToolSupport(e.message)
      ) {
        return {
          ...base,
          message: await openaiChat(r, req, false, delta, ctrl.signal),
          toolsUnsupported: true,
        };
      }
      throw e;
    }
  } catch (e) {
    if (ctrl.signal.aborted) {
      return {
        ...base,
        message: { role: "assistant", content: streamed.trim(), toolCalls: [] },
        toolsUnsupported: false,
        cancelled: true,
      };
    }
    throw e;
  } finally {
    if (requestId) controllers.delete(requestId);
  }
}

export async function listModels(r: Resolved): Promise<string[]> {
  const headers: Record<string, string> = {};
  if (r.def.kind === "anthropic") {
    headers["x-api-key"] = r.apiKey ?? "";
    headers["anthropic-version"] = "2023-06-01";
    headers["anthropic-dangerous-direct-browser-access"] = "true";
  } else if (r.apiKey) headers.authorization = `Bearer ${r.apiKey}`;
  let res: Response;
  try {
    res = await fetch(`${r.baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw networkError(e, r);
  }
  const body = await res.text();
  if (!res.ok) throw statusError(res.status, body, r);
  const v = JSON.parse(body) as { data?: { id?: string }[] };
  return [
    ...new Set(
      (v.data ?? [])
        .map((m) => (m.id ?? "").replace(/^models\//, ""))
        .filter(Boolean),
    ),
  ].sort();
}
