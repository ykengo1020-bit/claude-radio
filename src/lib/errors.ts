/** Rust の AppError（{ code, message }）に対応するエラー */
export class AppError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }

  static from(e: unknown): AppError {
    if (e instanceof AppError) return e;
    if (e && typeof e === "object" && "code" in e && "message" in e) {
      return new AppError(String(e.code), String(e.message));
    }
    if (e instanceof Error) return new AppError("unknown", e.message);
    if (typeof e === "string") return new AppError("unknown", e);
    return new AppError("unknown", "不明なエラーが発生しました");
  }
}

export function errorMessage(e: unknown): string {
  return AppError.from(e).message;
}
