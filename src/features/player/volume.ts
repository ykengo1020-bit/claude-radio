import { useSettingsStore } from "@/stores/settingsStore";

let volumeBeforeMute = 50;

/** ミュートの切り替え（解除するとミュート前の音量に戻す） */
export function toggleMute() {
  const st = useSettingsStore.getState();
  const v = st.settings.volume;
  if (v > 0) {
    volumeBeforeMute = v;
    st.update({ volume: 0 });
  } else {
    st.update({ volume: volumeBeforeMute || 50 });
  }
}
