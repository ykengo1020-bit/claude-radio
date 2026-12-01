/**
 * Google ドライブの「アプリ専用の見えないフォルダ」（appDataFolder）への読み書き。
 * 利用者のドライブの一覧には表示されず、このアプリだけが読み書きできる。
 */
import { AppError } from "@/lib/errors";
import { SYNC_FILE_NAME } from "./config";

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";

export interface RemoteFile {
  id: string;
  modifiedTime: string;
}

async function call(
  token: string,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new AppError(
      "api",
      "Google ドライブに接続できません。インターネット接続を確認してください",
    );
  }
  if (res.status === 401)
    throw new AppError(
      "auth",
      "Google との連携の有効期限が切れました。もう一度連携してください",
    );
  if (res.status === 403) {
    const body = await res.text();
    if (
      body.includes("accessNotConfigured") ||
      body.includes("SERVICE_DISABLED")
    )
      throw new AppError(
        "api",
        "Google Drive API が有効になっていません（Google Cloud の設定）",
      );
    if (body.includes("storageQuotaExceeded"))
      throw new AppError("api", "Google ドライブの空き容量が足りません");
    throw new AppError(
      "api",
      "Google ドライブへのアクセスが許可されていません。もう一度連携してください",
    );
  }
  if (!res.ok)
    throw new AppError(
      "api",
      `Google ドライブからエラーが返されました（${res.status}）`,
    );
  return res;
}

export async function findSyncFile(token: string): Promise<RemoteFile | null> {
  const url = new URL(`${API}/files`);
  url.searchParams.set("spaces", "appDataFolder");
  url.searchParams.set("q", `name = '${SYNC_FILE_NAME}' and trashed = false`);
  url.searchParams.set("fields", "files(id, modifiedTime)");
  url.searchParams.set("orderBy", "modifiedTime desc");
  const v = (await (await call(token, url.toString())).json()) as {
    files?: RemoteFile[];
  };
  return v.files?.[0] ?? null;
}

async function gzip(text: string): Promise<Blob> {
  const stream = new Blob([text])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).blob();
}

async function gunzip(buf: ArrayBuffer): Promise<string> {
  const stream = new Blob([buf])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

export async function download(token: string, id: string): Promise<string> {
  const res = await call(
    token,
    `${API}/files/${encodeURIComponent(id)}?alt=media`,
  );
  return gunzip(await res.arrayBuffer());
}

export async function upload(
  token: string,
  text: string,
  existingId: string | null,
): Promise<RemoteFile> {
  const data = await gzip(text);
  if (existingId) {
    const res = await call(
      token,
      `${UPLOAD}/files/${encodeURIComponent(existingId)}?uploadType=media&fields=id,modifiedTime`,
      {
        method: "PATCH",
        headers: { "content-type": "application/gzip" },
        body: data,
      },
    );
    return (await res.json()) as RemoteFile;
  }
  const boundary = `sp${Math.random().toString(36).slice(2)}`;
  const meta = JSON.stringify({
    name: SYNC_FILE_NAME,
    parents: ["appDataFolder"],
    mimeType: "application/gzip",
  });
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`,
    `--${boundary}\r\nContent-Type: application/gzip\r\n\r\n`,
    data,
    `\r\n--${boundary}--`,
  ]);
  const res = await call(
    token,
    `${UPLOAD}/files?uploadType=multipart&fields=id,modifiedTime`,
    {
      method: "POST",
      headers: { "content-type": `multipart/related; boundary=${boundary}` },
      body,
    },
  );
  return (await res.json()) as RemoteFile;
}

/** ドライブ上の同期データを消す（連携解除のときに選べる） */
export async function remove(token: string, id: string): Promise<void> {
  await call(token, `${API}/files/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
