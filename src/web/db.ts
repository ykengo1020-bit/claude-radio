/**
 * Web 版（iPhone・iPad）のデータベース。
 * デスクトップ版と同じ SQLite のスキーマ（src-tauri の migrations）を WebAssembly で動かし、
 * 端末のブラウザ内（IndexedDB）に保存する。
 */
import initSqlJs, { type Database, type SqlValue } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";

import m1 from "../../src-tauri/src/db/migrations/0001_init.sql?raw";
import m2 from "../../src-tauri/src/db/migrations/0002_ai_tool_messages.sql?raw";
import m3 from "../../src-tauri/src/db/migrations/0003_library.sql?raw";
import m4 from "../../src-tauri/src/db/migrations/0004_ai_memory.sql?raw";
import m5 from "../../src-tauri/src/db/migrations/0005_sync.sql?raw";
import { AppError } from "@/lib/errors";

const MIGRATIONS: [number, string][] = [
  [1, m1],
  [2, m2],
  [3, m3],
  [4, m4],
  [5, m5],
];

const IDB_NAME = "claude-radio";
const IDB_STORE = "db";
const IDB_KEY = "main";

let dbPromise: Promise<Database> | null = null;
let saveTimer: number | null = null;

export type Params = SqlValue[] | Record<string, SqlValue>;
export type Row = Record<string, SqlValue>;

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error("IndexedDB を開けません"));
  });
}

async function loadBytes(): Promise<Uint8Array | null> {
  try {
    const d = await idb();
    return await new Promise((resolve, reject) => {
      const tx = d.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () =>
        resolve((req.result as Uint8Array | undefined) ?? null);
      req.onerror = () =>
        reject(req.error ?? new Error("読み込みに失敗しました"));
    });
  } catch {
    return null;
  }
}

async function saveBytes(bytes: Uint8Array): Promise<void> {
  const d = await idb();
  await new Promise<void>((resolve, reject) => {
    const tx = d.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(bytes, IDB_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("保存に失敗しました"));
  });
}

function migrate(db: Database) {
  const current = Number(
    db.exec("PRAGMA user_version")[0]?.values[0]?.[0] ?? 0,
  );
  for (const [version, sql] of MIGRATIONS) {
    if (version <= current) continue;
    db.exec("BEGIN");
    try {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}

export function getDb(): Promise<Database> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const SQL = await initSqlJs({ locateFile: () => wasmUrl });
      const bytes = await loadBytes();
      const db = bytes ? new SQL.Database(bytes) : new SQL.Database();
      db.exec("PRAGMA foreign_keys = ON");
      migrate(db);
      // 端末を閉じる・別アプリに切り替える前に必ず保存する
      if (typeof window !== "undefined") {
        const flush = () => void flushNow();
        window.addEventListener("pagehide", flush);
        document.addEventListener(
          "visibilitychange",
          () => document.visibilityState === "hidden" && flush(),
        );
      }
      return db;
    })();
  }
  return dbPromise;
}

export async function schemaVersion(): Promise<number> {
  const db = await getDb();
  return Number(db.exec("PRAGMA user_version")[0]?.values[0]?.[0] ?? 0);
}

/** 書き込み後に呼ぶ。まとめて少し後に保存する */
export function scheduleSave() {
  if (saveTimer != null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void flushNow(), 800);
}

export async function flushNow(): Promise<void> {
  if (saveTimer != null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!dbPromise) return;
  const db = await dbPromise;
  try {
    await saveBytes(db.export());
  } catch (e) {
    console.error("DB の保存に失敗しました", e);
  }
}

// ── 小さなクエリ用ヘルパー（同期。getDb() の後に使う） ──

export class Sql {
  constructor(readonly db: Database) {}

  all(sql: string, params: Params = []): Row[] {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const out: Row[] = [];
      while (stmt.step()) out.push(stmt.getAsObject());
      return out;
    } catch (e) {
      throw wrap(e);
    } finally {
      stmt.free();
    }
  }

  /** 列の位置で取りたいとき */
  rows(sql: string, params: Params = []): SqlValue[][] {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const out: SqlValue[][] = [];
      while (stmt.step()) out.push(stmt.get());
      return out;
    } catch (e) {
      throw wrap(e);
    } finally {
      stmt.free();
    }
  }

  get(sql: string, params: Params = []): Row | null {
    return this.all(sql, params)[0] ?? null;
  }

  value<T = SqlValue>(sql: string, params: Params = []): T | null {
    const r = this.rows(sql, params)[0];
    return (r ? r[0] : null) as T | null;
  }

  run(sql: string, params: Params = []): number {
    try {
      this.db.run(sql, params);
    } catch (e) {
      throw wrap(e);
    }
    scheduleSave();
    return this.db.getRowsModified();
  }

  lastId(): number {
    return Number(this.value("SELECT last_insert_rowid()"));
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      scheduleSave();
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}

function wrap(e: unknown): AppError {
  if (e instanceof AppError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  return new AppError("db", `データベースエラー: ${msg}`);
}

let sqlInstance: Sql | null = null;
export async function sql(): Promise<Sql> {
  if (!sqlInstance) sqlInstance = new Sql(await getDb());
  return sqlInstance;
}

export const now = () => new Date().toISOString();
export const ph = (n: number) => Array(n).fill("?").join(",");
