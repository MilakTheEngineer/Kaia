import { app, BrowserWindow, dialog, ipcMain, protocol, safeStorage, session, shell } from "electron";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKaiaClient, previewOrigin } from "./kaia-client.js";
import { createProjectChat } from "./workspace-core.js";

const scheme = "kaia";
const host = "app";
const localOrigin = `${scheme}://${host}`;
const publicFiles = new URL("../public/", import.meta.url);
const desktopFiles = new URL("./", import.meta.url);
let client;
let folders = {};
let folderFile;
let selectedSource;
const projectChats = new Map();
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'";
const securityHeaders = { "Content-Security-Policy": policy, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const assets = new Map([
  ["/", [new URL("index.html", publicFiles), "text/html"]],
  ["/app.js", [new URL("app.js", publicFiles), "text/javascript"]],
  ["/app.css", [new URL("app.css", publicFiles), "text/css"]],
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
    if (before !== client.session()) clearProjectChats();
    return respond(JSON.stringify(result.data), result.status, "application/json");
  }
  const asset = request.method === "GET" && assets.get(url.pathname);
  if (!asset) return respond("Unknown page.", 404, "text/plain");
  const [file, type] = asset;
  let content = await readFile(file, "utf8");
  if (type === "text/html") content = content.replaceAll("{{KAIA_VERSION}}", `v${app.getVersion()}`);
  return respond(content, 200, type);
}

let window;
let working = false;

function clearProjectChats() {
  for (const editor of projectChats.values()) editor.clear();
  projectChats.clear();
  selectedSource = undefined;
}

function saveDesktopFile(file, content) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { mode: 0o600, flush: true });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function signedInClient(profile, origin) {
  const file = join(profile, "session.bin");
  const canEncrypt = safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== "basic_text";
  return createKaiaClient(origin, fetch, {
    read() {
      if (!canEncrypt) return;
      try {
        const saved = JSON.parse(safeStorage.decryptString(readFileSync(file)));
        if (saved.origin === origin) return saved.cookie;
      } catch (error) {
        if (error.code !== "ENOENT") console.warn("Kaia could not read the saved sign-in.");
      }
    },
    write(cookie) {
      try {
        if (cookie && canEncrypt) saveDesktopFile(file, safeStorage.encryptString(JSON.stringify({ origin, cookie })));
        else rmSync(file, { force: true });
      } catch {
        console.warn("Kaia could not update the saved sign-in.");
      }
    },
  });
}

function projectAction(name, handler, exclusive = true) {
  ipcMain.handle(`project-chat:${name}`, async (event, ...args) => {
    const source = event.senderFrame && URL.parse(event.senderFrame.url);
    if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame ||
        !source || !internal(source) || source.pathname !== "/") {
      return { error: "Local projects are available in the desktop chat." };
    }
    if (!client.signedIn()) return { error: "Sign in to work on a local project." };
    if (exclusive && working) return { error: "Kaia is already working on a project request." };
    const startedIn = client.session();
    if (exclusive) working = true;
    try {
      const data = await handler(...args);
      if (startedIn !== client.session()) return { error: "Sign in again to work on a local project." };
      return { data };
    } catch (error) {
      return { error: error.code ? "Kaia could not access that file." : error.message };
    } finally {
      if (exclusive) working = false;
    }
  });
}

const projectIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
function folderKey(projectId) {
  if (projectId === null) return "standalone";
  if (typeof projectId !== "string" || !projectIdPattern.test(projectId)) throw Error("Choose a valid project.");
  return projectId;
}

function checkSession(startedIn) {
  if (startedIn !== client.session()) throw Error("Sign in again to work on a project.");
}

async function confirmFolder(path) {
  const choice = await dialog.showMessageBox(window, {
    type: "warning", title: "Trust this folder?", message: "Trust this folder?",
    detail: `${path}\n\nKaia can read files here and propose changes. It saves changes when you approve them.`,
    buttons: ["Trust folder", "Cancel"], defaultId: 1, cancelId: 1,
  });
  return choice.response === 0;
}

async function openProjectFolder(path, key, startedIn, saved) {
  const actual = await realpath(path);
  const stat = await lstat(actual, { bigint: true });
  const location = { path: actual, dev: String(stat.dev), ino: String(stat.ino) };
  if (actual !== path || (saved && (saved.dev !== location.dev || saved.ino !== location.ino))) {
    throw Error("The project folder moved or was replaced. Choose the folder again.");
  }
  const editor = createProjectChat();
  const folder = await editor.chooseFolder(actual);
  checkSession(startedIn);
  if (folder.path !== actual) throw Error("The project folder changed. Choose the folder again.");
  if (!saved) {
    const next = { ...folders, [key]: location };
    saveDesktopFile(folderFile, JSON.stringify(next));
    folders = next;
  }
  const id = randomUUID();
  projectChats.set(id, editor);
  return { id, ...folder };
}

async function pickFolder() {
  const startedIn = client.session();
  const choice = await dialog.showOpenDialog(window, {
    title: "Choose a project folder", properties: ["openDirectory", "createDirectory"],
  });
  checkSession(startedIn);
  return choice.canceled ? null : realpath(choice.filePaths[0]);
}

async function selectFolder(projectId) {
  const key = folderKey(projectId);
  const startedIn = client.session();
  const path = await pickFolder();
  if (!path) return null;
  const saved = folders[key];
  if (saved?.path === path) {
    try { return await openProjectFolder(path, key, startedIn, saved); } catch (error) {
      checkSession(startedIn);
      if (!(error.code === "ENOENT" || error.message.includes("moved or was replaced"))) throw error;
    }
  }
  if (!await confirmFolder(path)) return null;
  checkSession(startedIn);
  return openProjectFolder(path, key, startedIn);
}

async function restoreFolder(projectId) {
  const key = folderKey(projectId);
  const saved = folders[key];
  if (!saved) return null;
  try {
    return await openProjectFolder(saved.path, key, client.session(), saved);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw Error("The project folder is unavailable. Choose the folder again.");
  }
}

async function pickSource() {
  const path = await pickFolder();
  if (!path) return null;
  selectedSource = { id: randomUUID(), path };
  return { ...selectedSource };
}

async function createProject(values, sourceId) {
  const startedIn = client.session();
  const name = typeof values?.name === "string" ? values.name.trim() : "";
  if (!name || name.length > 80) throw Error("Enter a project name up to 80 characters.");
  const source = sourceId ? selectedSource : undefined;
  if (sourceId && source?.id !== sourceId) throw Error("Choose the source folder again.");
  let path = source?.path;
  let base;
  if (!path) {
    if (/[<>:"/\\|?*\u0000-\u001f]/u.test(name) || /[. ]$/.test(name) ||
        /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name)) {
      throw Error("Use a project name that can also be a folder name.");
    }
    base = join(await realpath(app.getPath("documents")), "Kaia");
    path = join(base, name);
    for (let suffix = 2; ; suffix++) {
      try {
        await lstat(path);
        path = join(base, `${name} (${suffix})`);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        break;
      }
    }
  }
  if (!await confirmFolder(path)) return null;
  checkSession(startedIn);
  if (base) {
    await mkdir(base, { recursive: true });
    if (await realpath(base) !== base) throw Error("The default project location points to another folder.");
    checkSession(startedIn);
    await mkdir(path);
  }
  let project;
  try {
    if (await realpath(path) !== path) throw Error("The project folder changed. Choose the folder again.");
    checkSession(startedIn);
    const result = await client.request("POST", "/api/projects", { name, memory: values.memory, instructions: values.instructions });
    checkSession(startedIn);
    if (result.status !== 201) throw Error(result.data.error ?? "Kaia could not create the project.");
    project = result.data;
  } catch (error) {
    if (base) await rmdir(path).catch(() => {});
    throw error;
  }
  selectedSource = undefined;
  try {
    return { project, folder: await openProjectFolder(path, folderKey(project.id), startedIn) };
  } catch (error) {
    return { project, warning: error.message };
  }
}

function editorFor(id) {
  const editor = projectChats.get(id);
  if (!editor) throw Error("Choose the project folder again to continue working on its files.");
  return editor;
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
    if (internal(url) && url.pathname === "/") return;
    event.preventDefault();
    if (url.origin === "https://github.com" && /^\/MilakTheEngineer\/Kaia\/pull\/\d+$/.test(url.pathname)) {
      void shell.openExternal(url.href).catch(() => {});
    }
  });
  window.on("closed", () => {
    window = undefined;
    clearProjectChats();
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
    const profile = app.getPath("userData");
    const origin = previewOrigin(process.defaultApp && process.env.KAIA_DESKTOP_PREVIEW_ORIGIN);
    mkdirSync(profile, { recursive: true });
    client = signedInClient(profile, origin);
    folderFile = join(profile, "project-folders.json");
    try {
      const saved = JSON.parse(readFileSync(folderFile, "utf8"));
      if (saved && typeof saved === "object" && !Array.isArray(saved)) folders = saved;
    } catch (error) {
      if (error.code !== "ENOENT") console.warn("Kaia could not restore trusted project folders.");
    }
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    protocol.handle(scheme, handleRequest);
    projectAction("choose-folder", selectFolder);
    projectAction("restore-folder", restoreFolder, false);
    projectAction("pick-source", pickSource);
    projectAction("create-project", createProject);
    projectAction("propose", (id, model, task, history) => editorFor(id).propose(
      task, (prompt) => client.ask(model, prompt), typeof history === "string" ? history.slice(-1_000) : "",
      (query) => client.ask(model, query, { webSearch: true }),
    ));
    projectAction("apply", (id, draft) => editorFor(id).apply(draft));
    projectAction("discard", (id, draft) => editorFor(id).discard(draft));
    openWindow();
  });
  app.on("window-all-closed", () => app.quit());
}
