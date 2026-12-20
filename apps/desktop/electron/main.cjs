const { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, session } = require("electron");
const path = require("node:path");

// Permite que chamadas e sons recebidos sejam reproduzidos
// mesmo quando a negociação WebRTC termina fora do clique inicial.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

const pendingDisplaySources = new Map();
let mainWindow = null;
const pendingDeepLinks = [];

function queueDeepLink(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length > 2048 || !rawUrl.startsWith("projetochat://")) return;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send("app:deep-link", rawUrl);
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  pendingDeepLinks.push(rawUrl);
}

function flushDeepLinks() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return;
  while (pendingDeepLinks.length) mainWindow.webContents.send("app:deep-link", pendingDeepLinks.shift());
}

function extractDeepLink(argv) {
  return Array.isArray(argv) ? argv.find((value) => typeof value === "string" && value.startsWith("projetochat://")) : undefined;
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, commandLine) => {
    const deepLink = extractDeepLink(commandLine);
    if (deepLink) queueDeepLink(deepLink);
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    queueDeepLink(url);
  });
  const initialDeepLink = extractDeepLink(process.argv);
  if (initialDeepLink) pendingDeepLinks.push(initialDeepLink);
}

function frameKey(frame) {
  if (!frame) return null;
  return `${frame.processId}:${frame.routingId}`;
}

function createWindow() {
  const windowIcon = app.isPackaged
    ? path.join(__dirname, "../dist/mascot-icon.png")
    : path.join(__dirname, "../public/mascot-icon.png");
  mainWindow = new BrowserWindow({
    icon: windowIcon,
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: "#17191f",
    title: "Projeto Chat",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.on("did-finish-load", flushDeepLinks);
  if (!app.isPackaged) {
    mainWindow.loadURL("http://127.0.0.1:5173");
  } else {
    mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

ipcMain.handle("desktop:write-clipboard", async (_event, value) => {
  if (typeof value !== "string" || value.length > 10000) return false;
  try {
    clipboard.writeText(value);
    return true;
  } catch (error) {
    console.error("Não foi possível copiar para a área de transferência:", error);
    return false;
  }
});

ipcMain.handle("desktop:get-display-sources", async () => {
  const sources = await desktopCapturer.getSources({
    types: ["screen", "window"],
    thumbnailSize: { width: 480, height: 270 },
    fetchWindowIcons: true
  });

  return sources.map((source) => ({
    id: source.id,
    name: source.name,
    kind: source.id.startsWith("screen:") ? "screen" : "window",
    thumbnail: source.thumbnail.toDataURL(),
    displayId: source.display_id
  }));
});

ipcMain.handle("desktop:select-display-source", async (event, sourceId) => {
  if (typeof sourceId !== "string" || sourceId.length > 300) return false;
  const key = frameKey(event.senderFrame);
  if (!key) return false;

  const sources = await desktopCapturer.getSources({
    types: ["screen", "window"],
    thumbnailSize: { width: 16, height: 16 }
  });
  if (!sources.some((source) => source.id === sourceId)) return false;

  pendingDisplaySources.set(key, { sourceId });
  return true;
});

if (hasSingleInstanceLock) app.whenReady().then(() => {
  app.setAppUserModelId("br.com.projetochat.desktop");
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient("projetochat", process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient("projetochat");
  }

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const requestingUrl = webContents.getURL();
    const isTrustedApp = requestingUrl.startsWith("file://")
      || requestingUrl.startsWith("http://127.0.0.1:5173");
    const allowedPermission = permission === "media" || permission === "display-capture";
    callback(isTrustedApp && allowedPermission);
  });

  // A interface escolhe uma fonte explicitamente antes de chamar getDisplayMedia.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const key = frameKey(request.frame);
      const selection = key ? pendingDisplaySources.get(key) : undefined;
      if (key) pendingDisplaySources.delete(key);
      if (!selection?.sourceId) {
        callback(null);
        return;
      }

      const sources = await desktopCapturer.getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: 16, height: 16 }
      });
      const selectedSource = sources.find((source) => source.id === selection.sourceId);
      if (!selectedSource) {
        callback(null);
        return;
      }

      // Não conceda áudio loopback: ele captura a mistura geral do Windows,
      // incluindo outros aplicativos e potencialmente o próprio Projeto Chat.
      // O áudio será reativado quando houver captura nativa isolada por processo.
      callback({ video: selectedSource });
    } catch (error) {
      console.error("Não foi possível iniciar a captura da tela:", error);
      callback(null);
    }
  });

  createWindow();
  flushDeepLinks();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
