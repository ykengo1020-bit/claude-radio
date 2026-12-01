/**
 * React の外（AI のツール実行など）から画面遷移するための橋渡し。
 * AppShell がマウント時に navigate 関数を登録する。
 */
type NavigateFn = (path: string) => void;

let navigateFn: NavigateFn | null = null;
let currentPath = "/home";

export function registerNavigator(fn: NavigateFn | null) {
  navigateFn = fn;
}

export function setCurrentPath(path: string) {
  currentPath = path;
}

export function getCurrentPath(): string {
  return currentPath;
}

export function navigateTo(path: string): boolean {
  if (!navigateFn) return false;
  navigateFn(path);
  return true;
}
