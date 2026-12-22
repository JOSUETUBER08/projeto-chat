/// <reference types="vite/client" />

type DesktopUpdateStatus = {
  status: "idle" | "checking" | "available" | "downloading" | "downloaded" | "not-available" | "error";
  currentVersion?: string;
  version?: string | null;
  percent?: number;
  message?: string;
};

interface Window {
  desktop?: {
    platform: string;
    appVersion: string;
    getUpdateStatus?: () => Promise<DesktopUpdateStatus>;
    checkForUpdates?: () => Promise<DesktopUpdateStatus>;
    installUpdate?: () => Promise<boolean>;
    onUpdateStatus?: (listener: (status: DesktopUpdateStatus) => void) => () => void;
    writeClipboardText?: (value: string) => Promise<boolean>;
    getDisplaySources?: () => Promise<Array<{ id: string; name: string; kind: "screen" | "window"; thumbnail: string; displayId: string }>>;
    selectDisplaySource?: (sourceId: string) => Promise<boolean>;
    onDeepLink?: (listener: (url: string) => void) => () => void;
  };
}
