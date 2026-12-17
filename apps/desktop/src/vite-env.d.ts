/// <reference types="vite/client" />

interface Window {
  desktop?: {
    platform: string;
    appVersion: string;
    writeClipboardText?: (value: string) => Promise<boolean>;
    getDisplaySources?: () => Promise<Array<{ id: string; name: string; kind: "screen" | "window"; thumbnail: string; displayId: string }>>;
    selectDisplaySource?: (sourceId: string) => Promise<boolean>;
    onDeepLink?: (listener: (url: string) => void) => () => void;
  };
}
