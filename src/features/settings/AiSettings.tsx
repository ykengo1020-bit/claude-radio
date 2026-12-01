import { useCallback, useEffect, useState } from "react";
import { CircleCheck, CircleX, Cloud, Cpu, Download, ExternalLink, RefreshCw, Zap } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { modelFor, PROVIDERS, providerInfo } from "@/features/ai-director/providers";
import { errorMessage } from "@/lib/errors";
import { ipc, onOllamaPullProgress, openExternal } from "@/lib/ipc";
import { useApiKeyStore } from "@/stores/apiKeyStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { toast } from "@/stores/toastStore";
import type { AiTestResult, OllamaStatus, PullProgress } from "@/types/ai";
import type { AiProviderId } from "@/types/settings";
import { ApiKeyField } from "./ApiKeyField";
import { SettingsGroup, SettingsRow } from "./SettingsRow";
import styles from "./AiSettings.module.css";

const open = (url: string) => openExternal(url).catch((e) => toast.error(errorMessage(e)));

export function AiSettings() {
  const provider = useSettingsStore((s) => s.settings.aiProvider);
  const info = providerInfo(provider);

  return (
    <SettingsGroup
      title="AI ディレクター"
      description="会話でアプリを操作する AI の接続先です。PC の中で動く AI なら無料・回数制限なしで使えます。"
    >
      <div id="ai" className={styles.pickerWrap}>
        <ProviderPicker />
      </div>
      {provider === "ollama" && <OllamaPanel />}
      {(provider === "lmstudio" || provider === "custom") && <UrlRow provider={provider} />}
      {info.keyKind && (
        <ApiKeyField
          kind={info.keyKind}
          title={`${info.label} API キー${info.keyOptional ? "（任意）" : ""}`}
          description={info.tagline}
          placeholder={info.keyPlaceholder ?? ""}
          helpUrl={info.helpUrl}
        />
      )}
      <ModelRow provider={provider} />
      <TestRow provider={provider} />
    </SettingsGroup>
  );
}

function ProviderPicker() {
  const provider = useSettingsStore((s) => s.settings.aiProvider);
  const update = useSettingsStore((s) => s.update);
  const statuses = useApiKeyStore((s) => s.statuses);

  const group = (local: boolean) => (
    <div className={styles.group}>
      <p className={styles.groupLabel}>
        {local ? <Cpu size={13} /> : <Cloud size={13} />}
        {local ? "PC の中で動く（無料）" : "クラウド（API キーが必要）"}
      </p>
      <div className={styles.cards} role="radiogroup" aria-label="AI の接続先">
        {PROVIDERS.filter((p) => p.local === local).map((p) => {
          const keyOk = p.keyKind ? statuses[p.keyKind]?.configured : undefined;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={provider === p.id}
              className={styles.card}
              onClick={() => update({ aiProvider: p.id })}
            >
              <span className={styles.cardTitle}>
                {p.label}
                {keyOk && <CircleCheck size={13} className={styles.cardOk} aria-label="キー設定済み" />}
              </span>
              <span className={styles.cardTagline}>{p.tagline}</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className={styles.picker}>
      {group(true)}
      {group(false)}
    </div>
  );
}

function ModelRow({ provider }: { provider: AiProviderId }) {
  const aiModels = useSettingsStore((s) => s.settings.aiModels);
  const update = useSettingsStore((s) => s.update);
  const flush = useSettingsStore((s) => s.flush);
  const info = providerInfo(provider);
  const current = modelFor(provider, aiModels);
  const [draft, setDraft] = useState(current);
  const [options, setOptions] = useState<string[]>(info.suggestedModels);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setDraft(current);
    setOptions(info.suggestedModels);
    // 接続先を切り替えたときだけ入力欄を初期化する
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  const commit = (value: string) => {
    const v = value.trim();
    if (v === (aiModels[provider] ?? "")) return;
    update({ aiModels: { ...aiModels, [provider]: v } });
  };

  const fetchModels = async () => {
    setLoading(true);
    try {
      await flush();
      const list = await ipc.aiListModels(provider);
      setOptions(list.length ? list : info.suggestedModels);
      toast.info(list.length ? `${list.length} 個のモデルが見つかりました` : "モデルが見つかりませんでした");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <SettingsRow label="モデル" description={info.defaultModel ? `空欄なら「${info.defaultModel}」を使います` : "使うモデル名を入力するか、一覧から選んでください"}>
      <input
        className={styles.input}
        list={`models-${provider}`}
        value={draft}
        placeholder={info.defaultModel || "モデル名"}
        spellCheck={false}
        aria-label="モデル"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => commit(draft)}
        onKeyDown={(e) => e.key === "Enter" && commit(draft)}
      />
      <datalist id={`models-${provider}`}>
        {options.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <Button size="sm" icon={<RefreshCw size={13} />} loading={loading} onClick={() => void fetchModels()}>
        一覧を取得
      </Button>
    </SettingsRow>
  );
}

function UrlRow({ provider }: { provider: "lmstudio" | "custom" }) {
  const key = provider === "lmstudio" ? "lmstudioUrl" : "customBaseUrl";
  const value = useSettingsStore((s) => s.settings[key]);
  const update = useSettingsStore((s) => s.update);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const info = providerInfo(provider);

  return (
    <SettingsRow
      label={provider === "lmstudio" ? "LM Studio のアドレス" : "接続先のアドレス"}
      description={info.note}
    >
      <input
        className={styles.input}
        value={draft}
        placeholder={provider === "lmstudio" ? "http://localhost:1234" : "http://localhost:8080/v1"}
        spellCheck={false}
        aria-label="アドレス"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft.trim() !== value && update({ [key]: draft.trim() })}
      />
      {provider === "lmstudio" && (
        <Button size="sm" icon={<ExternalLink size={13} />} onClick={() => void open(info.helpUrl)}>
          入手
        </Button>
      )}
    </SettingsRow>
  );
}

function TestRow({ provider }: { provider: AiProviderId }) {
  const flush = useSettingsStore((s) => s.flush);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: true; r: AiTestResult } | { ok: false; message: string } | null>(null);
  useEffect(() => setResult(null), [provider]);

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      await flush();
      setResult({ ok: true, r: await ipc.aiTest(provider) });
    } catch (e) {
      setResult({ ok: false, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.testRow}>
      <div className={styles.testText}>
        <p className={styles.testLabel}>接続テスト</p>
        {result == null && <p className={styles.muted}>AI に短いメッセージを送って、返事が来るか確かめます</p>}
        {result?.ok === true && (
          <p className={styles.testOk} data-selectable>
            <CircleCheck size={14} /> 「{result.r.reply || "（空の返事）"}」 — {result.r.model}・
            {(result.r.elapsedMs / 1000).toFixed(1)} 秒
          </p>
        )}
        {result?.ok === false && (
          <p className={styles.testNg} data-selectable>
            <CircleX size={14} /> {result.message}
          </p>
        )}
      </div>
      <Button variant="primary" icon={<Zap size={14} />} loading={busy} onClick={() => void run()}>
        テスト
      </Button>
    </div>
  );
}

const RECOMMENDED = [
  { name: "qwen3:8b", size: "約 5GB", note: "おすすめ・バランス型" },
  { name: "qwen3:4b", size: "約 2.5GB", note: "軽量・高速" },
  { name: "qwen3:14b", size: "約 9GB", note: "高品質・VRAM 12GB 以上向け" },
];

function OllamaPanel() {
  const aiModels = useSettingsStore((s) => s.settings.aiModels);
  const ollamaUrl = useSettingsStore((s) => s.settings.ollamaUrl);
  const update = useSettingsStore((s) => s.update);
  const [status, setStatus] = useState<OllamaStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [pulling, setPulling] = useState<PullProgress | null>(null);
  const [urlDraft, setUrlDraft] = useState(ollamaUrl);
  const selected = modelFor("ollama", aiModels);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      setStatus(await ipc.ollamaStatus());
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check, ollamaUrl]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void onOllamaPullProgress((p) => setPulling(p.done ? null : p)).then((u) => (unlisten = u));
    return () => unlisten?.();
  }, []);

  const pull = async (model: string) => {
    setPulling({ model, status: "準備中", completed: null, total: null, done: false });
    try {
      await ipc.ollamaPull(model);
      toast.success(`${model} をダウンロードしました`);
      update({ aiModels: { ...aiModels, ollama: model } });
      await check();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPulling(null);
    }
  };

  const installed = new Set(status?.models.map((m) => m.name) ?? []);
  const pct = pulling?.total ? Math.floor(((pulling.completed ?? 0) / pulling.total) * 100) : null;

  return (
    <div className={styles.ollama}>
      <div className={styles.ollamaHead}>
        {status?.running ? (
          <p className={styles.testOk}>
            <CircleCheck size={14} /> Ollama は起動しています{status.version ? `（v${status.version}）` : ""}
          </p>
        ) : (
          <p className={styles.testNg}>
            <CircleX size={14} /> {checking && !status ? "確認中…" : "Ollama が起動していないか、インストールされていません"}
          </p>
        )}
        <div className={styles.ollamaActions}>
          {!status?.running && (
            <Button size="sm" variant="primary" icon={<Download size={13} />} onClick={() => void open("https://ollama.com/download")}>
              Ollama を入手
            </Button>
          )}
          <Button size="sm" icon={<RefreshCw size={13} />} loading={checking} onClick={() => void check()}>
            再確認
          </Button>
        </div>
      </div>

      {!status?.running && (
        <ol className={styles.steps}>
          <li>「Ollama を入手」から Windows 版をダウンロードしてインストールします。</li>
          <li>インストールが終わると Ollama が自動で起動します（タスクバー右下にラマのアイコン）。</li>
          <li>「再確認」を押すと、ここからモデルをダウンロードできるようになります。</li>
        </ol>
      )}

      {status?.running && (
        <>
          <p className={styles.subLabel}>モデル</p>
          <div className={styles.models}>
            {RECOMMENDED.map((m) => {
              const has = installed.has(m.name) || installed.has(`${m.name}:latest`);
              const isPulling = pulling?.model === m.name;
              return (
                <div key={m.name} className={styles.model} data-selected={selected === m.name || undefined}>
                  <div className={styles.modelText}>
                    <span className={styles.modelName}>{m.name}</span>
                    <span className={styles.muted}>
                      {m.note}・{m.size}
                    </span>
                    {isPulling && (
                      <span className={styles.progress}>
                        <span className={styles.progressBar} style={{ width: `${pct ?? 0}%` }} />
                      </span>
                    )}
                    {isPulling && (
                      <span className={styles.muted}>
                        {pct != null ? `${pct}%` : pulling?.status}
                      </span>
                    )}
                  </div>
                  {has ? (
                    <Button
                      size="sm"
                      variant={selected === m.name ? "primary" : "secondary"}
                      onClick={() => update({ aiModels: { ...aiModels, ollama: m.name } })}
                    >
                      {selected === m.name ? "使用中" : "使う"}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      icon={<Download size={13} />}
                      loading={isPulling}
                      disabled={pulling != null && !isPulling}
                      onClick={() => void pull(m.name)}
                    >
                      ダウンロード
                    </Button>
                  )}
                </div>
              );
            })}
            {status.models
              .filter((m) => !RECOMMENDED.some((r) => r.name === m.name || `${r.name}:latest` === m.name))
              .map((m) => (
                <div key={m.name} className={styles.model} data-selected={selected === m.name || undefined}>
                  <div className={styles.modelText}>
                    <span className={styles.modelName}>{m.name}</span>
                    <span className={styles.muted}>インストール済み・{(m.sizeBytes / 1e9).toFixed(1)}GB</span>
                  </div>
                  <Button
                    size="sm"
                    variant={selected === m.name ? "primary" : "secondary"}
                    onClick={() => update({ aiModels: { ...aiModels, ollama: m.name } })}
                  >
                    {selected === m.name ? "使用中" : "使う"}
                  </Button>
                </div>
              ))}
          </div>
        </>
      )}

      <div className={styles.urlLine}>
        <span className={styles.muted}>アドレス</span>
        <input
          className={styles.input}
          value={urlDraft}
          spellCheck={false}
          aria-label="Ollama のアドレス"
          onChange={(e) => setUrlDraft(e.target.value)}
          onBlur={() => urlDraft.trim() !== ollamaUrl && update({ ollamaUrl: urlDraft.trim() })}
        />
      </div>
    </div>
  );
}
