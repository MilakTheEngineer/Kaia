import { app, BrowserWindow, dialog, ipcMain, protocol, session, shell } from "electron";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createKaiaClient, previewOrigin } from "./kaia-client.js";
import { createWorkspace } from "./workspace-core.js";

const scheme = "kaia";
const host = "app";
const localOrigin = `${scheme}://${host}`;
const publicFiles = new URL("../public/", import.meta.url);
const desktopFiles = new URL("./", import.meta.url);
const client = createKaiaClient(previewOrigin(process.defaultApp && process.env.KAIA_DESKTOP_PREVIEW_ORIGIN));
const workspace = createWorkspace();
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'";
const securityHeaders = { "Content-Security-Policy": policy, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const assets = new Map([
  ["/", [new URL("index.html", publicFiles), "text/html"]],
  ["/app.js", [new URL("app.js", publicFiles), "text/javascript"]],
  ["/app.css", [new URL("app.css", publicFiles), "text/css"]],
  ["/workspace", [new URL("workspace.html", desktopFiles), "text/html"]],
  ["/workspace.js", [new URL("workspace-ui.js", desktopFiles), "text/javascript"]],
  ["/workspace.css", [new URL("workspace.css", desktopFiles), "text/css"]],
]);

function internal(url) {
  return url.protocol === `${scheme}:` && url.host === host && !url.username && !url.password;
}

function respond(data, status, type) {
  return new Response(data, { status, headers: { ...securityHeaders, "Content-Type": `${type}; charset=utf-8` } });
}

async function handleRequest(request) {
  const url = new URL(request.url);
  if (!internal(url)) return respond("Unknown page.", 404, "text/plain");
  if (url.pathname.startsWith("/api/")) {
    let body;
    if (request.method === "POST") {
      try {
        body = await request.json();
      } catch {
        return respond(JSON.stringify({ error: "Invalid request." }), 400, "application/json");
      }
    }
    const before = client.session();
    const result = await client.request(request.method, url.pathname, body);
    if (before !== client.session()) workspace.clear();
    return respond(JSON.stringify(result.data), result.status, "application/json");
  }
  const asset = request.method === "GET" && assets.get(url.pathname);
  if (!asset) return respond("Unknown page.", 404, "text/plain");
  const [file, type] = asset;
  let content = await readFile(file, "utf8");
  if (url.pathname === "/") {
    content = content.replace("</head>", '  <link rel="stylesheet" href="/workspace.css">\n</head>')
      .replace('data-new title="Start a new conversation">＋ New chat</button>', 'data-new title="Start a new conversation">＋ New chat</button>\n' +
        '        <a class="home-nav-link" href="/workspace">Workspace</a>');
  }
  if (type === "text/html") content = content.replaceAll("{{KAIA_VERSION}}", `v${app.getVersion()}`);
  return respond(content, 200, type);
}

let window;
let working = false;

function workspaceAction(name, handler) {
  ipcMain.handle(`workspace:${name}`, async (event, ...args) => {
    const source = event.senderFrame && new URL(event.senderFrame.url);
    if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame ||
        !source || !internal(source) || source.pathname !== "/workspace") {
      return { error: "Workspace access is available in the desktop window." };
    }
    if (!client.signedIn()) return { error: "Sign in from Chat to use Workspace." };
    if (name === "state") return { data: { ...workspace.snapshot(), working } };
    if (working) return { error: "Kaia is already working on a file." };
    working = true;
    try {
      return { data: await handler(...args) };
    } catch (error) {
      return { error: error.code ? "Kaia could not access that file." : error.message };
    } finally {
      working = false;
    }
  });
}

async function selectFolder() {
  const startedIn = client.session();
  const choice = await dialog.showOpenDialog(window, { title: "Choose a Kaia workspace", properties: ["openDirectory"] });
  if (startedIn !== client.session()) throw Error("Sign in again before choosing a folder.");
  return choice.canceled ? null : workspace.chooseFolder(choice.filePaths[0]);
}

async function selectFile() {
  const { root } = workspace.snapshot();
  if (!root) throw Error("Choose a workspace folder first.");
  const startedIn = client.session();
  const choice = await dialog.showOpenDialog(window, { title: "Choose a file", defaultPath: root, properties: ["openFile"] });
  if (startedIn !== client.session()) throw Error("Sign in again before choosing a file.");
  return choice.canceled ? null : workspace.chooseFile(choice.filePaths[0]);
}

function openWindow() {
  window = new BrowserWindow({
    title: "Kaia Desktop", width: 1160, height: 780, minWidth: 620, minHeight: 520,
    backgroundColor: "#171b19", autoHideMenuBar: true,
    webPreferences: {
      preload: fileURLToPath(new URL("preload.cjs", desktopFiles)),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
    },
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (client.canOpenSource(url)) void shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, destination) => {
    const url = new URL(destination);
    if (internal(url) && ["/", "/workspace"].includes(url.pathname)) return;
    event.preventDefault();
    if (url.origin === "https://github.com" && /^\/MilakTheEngineer\/Kaia\/pull\/\d+$/.test(url.pathname)) {
      void shell.openExternal(url.href).catch(() => {});
    }
  });
  window.on("closed", () => {
    window = undefined;
    workspace.clear();
  });
  void window.loadURL(`${localOrigin}/`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    protocol.handle(scheme, handleRequest);
    workspaceAction("state", workspace.snapshot);
    workspaceAction("choose-folder", selectFolder);
    workspaceAction("choose-file", selectFile);
    workspaceAction("propose", (model, task) => workspace.propose(task, (prompt) => client.ask(model, prompt)));
    workspaceAction("apply", workspace.apply);
    workspaceAction("discard", workspace.discard);
    openWindow();
  });
  app.on("window-all-closed", () => app.quit());
}
