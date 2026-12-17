const { contextBridge, ipcRenderer } = require("electron");
const deepLinkListeners = new Set();
const pendingDeepLinkUrls = [];

ipcRenderer.on("app:deep-link", (_event, url) => {
  if (typeof url !== "string") return;
  if (deepLinkListeners.size === 0) pendingDeepLinkUrls.push(url);
  else for (const listener of deepLinkListeners) listener(url);
});

contextBridge.exposeInMainWorld("desktop", {
  platform: process.platform,
  appVersion: "0.25.0",
  writeClipboardText: (value) => ipcRenderer.invoke("desktop:write-clipboard", value),
  getDisplaySources: () => ipcRenderer.invoke("desktop:get-display-sources"),
  selectDisplaySource: (sourceId) => ipcRenderer.invoke("desktop:select-display-source", sourceId),
  onDeepLink: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    deepLinkListeners.add(listener);
    while (pendingDeepLinkUrls.length) listener(pendingDeepLinkUrls.shift());
    return () => deepLinkListeners.delete(listener);
  }
});
