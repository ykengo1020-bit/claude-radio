/**
 * YouTube IFrame Player の操作をまとめたモジュール（公式の埋め込みプレイヤーのみを使う）。
 * プレイヤーはアプリ全体で 1 つだけ作り、画面を切り替えても破棄しない。
 */

export interface PlayerHandlers {
  onReady: () => void;
  onStateChange: (state: number) => void;
  onError: (code: number) => void;
}

let player: YT.Player | null = null;
let ready = false;
let apiPromise: Promise<void> | null = null;

function loadApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.async = true;
    s.onerror = () => {
      apiPromise = null;
      reject(new Error("YouTube プレイヤーを読み込めませんでした。インターネット接続を確認してください"));
    };
    document.head.appendChild(s);
  });
  return apiPromise;
}

export async function mount(el: HTMLElement, h: PlayerHandlers): Promise<void> {
  await loadApi();
  if (player) return;
  player = new window.YT!.Player(el, {
    width: "100%",
    height: "100%",
    // Cookie を使わない公式ドメイン。Referer の送信は index.html の referrer ポリシーで行う
    host: "https://www.youtube-nocookie.com",
    playerVars: {
      autoplay: 0,
      playsinline: 1,
      rel: 0,
      modestbranding: 1,
      enablejsapi: 1,
      origin: window.location.origin,
      hl: "ja",
    },
    events: {
      onReady: () => {
        ready = true;
        h.onReady();
      },
      onStateChange: (e) => h.onStateChange(e.data),
      onError: (e) => h.onError(e.data),
    },
  });
}

export const isReady = () => ready && player != null;

export function load(videoId: string, startSeconds = 0, autoplay = true) {
  if (!player || !ready) return;
  const o = { videoId, startSeconds: Math.max(0, Math.floor(startSeconds)) };
  if (autoplay) player.loadVideoById(o);
  else player.cueVideoById(o);
}

export const play = () => player?.playVideo();
export const pause = () => player?.pauseVideo();
export const stop = () => player?.stopVideo();
export const seek = (sec: number) => player?.seekTo(Math.max(0, sec), true);
export const setVolume = (v: number) => {
  if (!player || !ready) return;
  player.setVolume(Math.round(v));
  if (v > 0) player.unMute();
};
export const setRate = (r: number) => ready && player?.setPlaybackRate(r);
export const currentTime = () => (ready && player ? player.getCurrentTime() || 0 : 0);
export const duration = () => (ready && player ? player.getDuration() || 0 : 0);

/** YouTube のエラーコード → 日本語 */
export function errorText(code: number): string {
  switch (code) {
    case 2:
      return "動画の指定が正しくありません";
    case 5:
      return "この動画はプレイヤーで再生できません";
    case 100:
      return "動画が見つかりません（削除または非公開）";
    case 101:
    case 150:
      return "この動画は投稿者が外部サイトでの再生を許可していません";
    case 152:
    case 153:
      return "プレイヤーの設定エラー（YouTube 側が再生を拒否しました）";
    default:
      return `再生できませんでした（エラー ${code}）`;
  }
}
