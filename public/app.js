const root = document.querySelector("#home-ai");
const chatScreen = root.querySelector('[data-screen="chat"]');
const signInScreen = root.querySelector('[data-screen="signin"]');
const signIn = root.querySelector("[data-login]");
const email = signIn.elements.email;
const password = signIn.elements.password;
const loginButton = signIn.querySelector("button");
const loginError = root.querySelector("[data-login-error]");
const chatError = root.querySelector("[data-chat-error]");
const historyBlock = root.querySelector("[data-history-block]");
const history = root.querySelector("[data-history]");
const title = root.querySelector("#home-chat-title");
const transcript = root.querySelector("[data-messages]");
const model = root.querySelector("[data-model]");
const prompt = root.querySelector("[data-prompt]");
const compose = root.querySelector("[data-compose]");
const send = root.querySelector("[data-send]");
const localProjectControls = root.querySelector("[data-local-project]");
const chooseLocalFolder = root.querySelector("[data-choose-local-folder]");
const localReview = root.querySelector("[data-local-review]");
const localReviewFile = root.querySelector("[data-local-review-file]");
const localReviewUrl = root.querySelector("[data-local-review-url]");
const localReviewDiff = root.querySelector("[data-local-review-diff]");
const localApply = root.querySelector("[data-local-apply]");
const localDiscard = root.querySelector("[data-local-discard]");
const projectChat = window.kaiaProjectChat;
const attachmentMenu = root.querySelector("[data-attach-menu]");
const attachmentPick = root.querySelector("[data-attach-pick]");
const attachmentInput = root.querySelector("[data-attach-input]");
const draftFiles = root.querySelector("[data-draft-attachments]");
const webSearchPick = root.querySelector("[data-web-search]");
const clearWebSearch = root.querySelector("[data-clear-web-search]");
const webSources = root.querySelector("[data-web-sources]");
const webSourcesList = root.querySelector("[data-web-sources-list]");
const composerSelections = root.querySelector("[data-composer-selections]");
const status = root.querySelector("[data-status]");
const historyKey = "home-ai-chats";
const passwordScreen = root.querySelector('[data-screen="password"]');
const passwordForm = root.querySelector("[data-password-form]");
const passwordError = root.querySelector("[data-password-error]");
const passwordRequired = root.querySelector("[data-password-required]");
const changeButton = root.querySelector("[data-account-open]");
const accountBack = root.querySelector("[data-account-back]");
const accountStatus = root.querySelector("[data-account-status]");
const searchButton = root.querySelector("[data-search-chats]");
const searchDialog = root.querySelector("[data-search-dialog]");
const searchQuery = root.querySelector("[data-search-query]");
const searchResults = root.querySelector("[data-search-results]");
const searchStatus = root.querySelector("[data-search-status]");
const searchError = root.querySelector("[data-search-error]");
const historySettings = root.querySelector("[data-history-settings]");
const settingsButton = root.querySelector("[data-history-settings-open]");
const archiveButton = root.querySelector("[data-open-archive]");
const archivePanel = root.querySelector("[data-archive-panel]");
const archiveQuery = root.querySelector("[data-archive-query]");
const archiveList = root.querySelector("[data-archive-list]");
const archiveStatus = root.querySelector("[data-archive-status]");
const archiveError = root.querySelector("[data-archive-error]");
const deleteDialog = root.querySelector("[data-delete-dialog]");
const deleteForm = root.querySelector("[data-delete-form]");
const deleteError = root.querySelector("[data-delete-error]");
const projectsSection = root.querySelector("[data-projects]");
const projectList = root.querySelector("[data-project-list]");
const projectControls = root.querySelector("[data-project-controls]");
const projectBack = root.querySelector("[data-project-back]");
const projectChats = root.querySelector("[data-project-chats]");
const projectHistory = root.querySelector("[data-project-history]");
const projectDialog = root.querySelector("[data-project-dialog]");
const projectForm = root.querySelector("[data-project-form]");
const projectError = root.querySelector("[data-project-error]");
const projectSave = root.querySelector("[data-project-save]");
const newProjectSource = root.querySelector("[data-new-project-source]");
const newProjectFolder = root.querySelector("[data-new-project-folder]");
const pickProjectSource = root.querySelector("[data-pick-project-source]");
const sourcesDialog = root.querySelector("[data-sources-dialog]");
const sourcesList = root.querySelector("[data-sources-list]");
const sourcesError = root.querySelector("[data-sources-error]");
const filePicker = root.querySelector("#project-files");
let emailLogin = false;

const blank = (projectId = null) => ({ title: "New chat", messages: [], projectId });
let chats = [];
let active = blank();
const desktop = location.protocol === "kaia:";
const selectionKey = "kaia-selected-project";
let historyEnabled = false;
let archivedChats = [];
let deletingChat;
let historyBusy = false;
let searchTimer;
let searchGeneration = 0;
let projects = [];
let projectLimits;
let projectsEnabled = false;
let editingProject;
let chosenProjectSource;
let sourceProjectId;
let sourcesBusy = false;
let navigation = 0;
let signInGeneration = 0;
let pending = null;
let localBusy = false;
let attachmentLimits;
let imageModels = [];
let draftAttachments = [];
let readingAttachments = false;
let attachmentDraft = 0;
let webSearchAvailable = false;
let webSearchSelected = false;
let liveReply;
let statusTimer;
function alertAt(element, message = "") {
  element.textContent = message;
  element.hidden = !message;
}

async function request(path, body) {
  const options = body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  };
  const response = await fetch(path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && path !== "/api/login") showSignIn();
    const error = new Error(data?.error ?? "Kaia could not process the request.");
    error.retryable = [502, 503, 504].includes(response.status);
    throw error;
  }
  if (!data) throw new TypeError("Kaia returned an invalid response.");
  return data;
}

function save() {
  try {
    const recent = chats.filter(({ id }) => !id).slice(0, 12)
      .map(({ localProject, localDraft, loadingFolder, ...chat }) => chat);
    sessionStorage.setItem(historyKey, JSON.stringify(recent));
  } catch {
    // Chats remain available while the page is open.
  }
}

function getHistory() {
  try {
    return JSON.parse(sessionStorage.getItem(historyKey) ?? "[]");
  } catch {
    return [];
  }
}

function showSignIn(session) {
  signInGeneration++;
  navigation++;
  if (session) emailLogin = session.emailLogin === true;
  clearInterval(statusTimer);
  chatScreen.hidden = true;
  passwordScreen.hidden = true;
  passwordForm.reset();
  signInScreen.hidden = false;
  chats = [];
  archivedChats = [];
  historyEnabled = false;
  projects = [];
  projectLimits = undefined;
  projectsEnabled = false;
  active = blank();
  pending = null;
  attachmentLimits = undefined;
  imageModels = [];
  webSearchAvailable = false;
  resetAttachments();
  projectDialog.close();
  sourcesDialog.close();
  searchDialog.close();
  deleteDialog.close();
  historySettings.close();
  webSources.close();
  email.closest("label").hidden = !emailLogin;
  email.disabled = !emailLogin;
  email.required = emailLogin;
  root.querySelector("[data-password-label]").textContent = emailLogin ? "Password" : "Access key";
  password.disabled = false;
  loginButton.disabled = false;
}

async function showChat(session) {
  const generation = ++signInGeneration;
  emailLogin = session.emailLogin === true;
  if (session.mustChangePassword) return showPassword(true);
  changeButton.hidden = !emailLogin;
  model.replaceChildren(...session.models.map(({ label, id }) => new Option(label, id)));
  chats = getHistory();
  projectsEnabled = session.projects === true;
  historyEnabled = session.conversationHistory === true;
  attachmentLimits = projectsEnabled ? session.attachmentLimits : undefined;
  imageModels = session.imageModels ?? [];
  webSearchAvailable = session.webSearch === true;
  active = projectsEnabled ? blank() : chats[0] ?? blank();
  signInScreen.hidden = true;
  passwordScreen.hidden = true;
  chatScreen.hidden = false;
  renderStatus(session.online);
  alertAt(chatError);
  renderChat();
  clearInterval(statusTimer);
  statusTimer = setInterval(updateStatus, 6000);
  const opening = navigation;
  if (projectsEnabled) {
    try {
      const overview = await request("/api/projects");
      if (generation !== signInGeneration) return;
      projects = overview.projects;
      projectLimits = overview.limits;
      chats = [...overview.conversations, ...chats.filter(({ id }) => !id)];
      filePicker.accept = projectLimits.extensions.join(",");
      root.querySelector("[data-files-help]").textContent =
        `${projectLimits.extensions.join(", ")} · ${projectLimits.bytes / 1024} KB per file · ${projectLimits.files} files per project`;
      renderChat();
    } catch (error) {
      if (generation === signInGeneration) alertAt(chatError, error.message);
    }
  }
  if (projectChat && generation === signInGeneration && opening === navigation) {
    const selected = rememberedProject();
    if (selected === "standalone" || projects.some(({ id }) => id === selected)) {
      await startChat(selected === "standalone" ? null : selected, undefined, selected === "standalone");
    }
  }
}

function showPassword(required) {
  passwordForm.reset();
  alertAt(passwordError);
  alertAt(accountStatus);
  passwordRequired.hidden = !required;
  accountBack.hidden = required;
  passwordForm.querySelector("[data-logout]").hidden = !required;
  signInScreen.hidden = true;
  chatScreen.hidden = true;
  passwordScreen.hidden = false;
  passwordForm.elements.currentPassword.focus();
}

changeButton.addEventListener("click", () => showPassword(false));
accountBack.addEventListener("click", () => {
  passwordForm.reset();
  passwordScreen.hidden = true;
  chatScreen.hidden = false;
  changeButton.focus();
});
passwordForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const { currentPassword, newPassword, confirmation } = passwordForm.elements;
  const submit = passwordForm.querySelector('[type="submit"]');
  alertAt(passwordError);
  if (newPassword.value !== confirmation.value) return alertAt(passwordError, "The new passwords do not match.");
  submit.disabled = true;
  try {
    await request("/api/account/password", { currentPassword: currentPassword.value, newPassword: newPassword.value });
    passwordForm.reset();
    if (projectChat || !passwordRequired.hidden) await showChat(await request("/api/session"));
    else { passwordScreen.hidden = true; chatScreen.hidden = false; }
    alertAt(accountStatus, "Password updated.");
    changeButton.focus();
  } catch (error) {
    alertAt(passwordScreen.hidden ? loginError : passwordError, error.message);
  } finally {
    submit.disabled = false;
  }
});

function renderStatus(online) {
  status.dataset.online = String(online);
  status.textContent = online ? "Home PC online" : "Home PC offline";
}

async function updateStatus() {
  try {
    const response = await request("/api/status");
    renderStatus(response.online);
    imageModels = response.imageModels ?? [];
    webSearchAvailable = response.webSearch === true;
  } catch {
    status.dataset.online = "false";
    status.textContent = "Connection unavailable";
    imageModels = [];
    webSearchAvailable = false;
  }
  updateAttachmentOptions();
}

function currentProject() {
  return projects.find(({ id }) => id === active.projectId);
}

function sameChat(a, b) {
  return Boolean(a && b && (a === b || (a.id && a.id === b.id)));
}

function navButton(label, selected, open) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  if (selected) button.setAttribute("aria-current", "true");
  button.addEventListener("click", open);
  return button;
}

function rememberedProject() {
  try { return localStorage.getItem(selectionKey); } catch { return null; }
}

function rememberProject(projectId, standalone = false) {
  if (!projectChat) return;
  try {
    if (projectId || standalone) localStorage.setItem(selectionKey, projectId ?? "standalone");
    else localStorage.removeItem(selectionKey);
  } catch {}
}

async function loadProjectFolder(chat, opening, standalone) {
  if (!projectChat || (!chat.projectId && !standalone) || chat.localProject) return;
  try {
    const { data, error } = await projectChat.restoreFolder(chat.projectId);
    if (opening !== navigation) return;
    if (error) throw Error(error);
    if (data) chat.localProject = data;
  } catch (error) {
    if (opening === navigation) alertAt(chatError, error.message);
  } finally {
    if (opening === navigation) {
      chat.loadingFolder = false;
      renderChat();
    }
  }
}

async function startChat(projectId = null, localProject, restoreStandalone = false) {
  const opening = ++navigation;
  active = blank(projectId);
  const chat = active;
  if (localProject) active.localProject = localProject;
  chat.loadingFolder = Boolean(projectChat && !localProject && (projectId || restoreStandalone));
  rememberProject(projectId, Boolean(localProject) || restoreStandalone);
  prompt.value = "";
  resetAttachments();
  alertAt(chatError);
  renderChat();
  prompt.focus();
  await loadProjectFolder(chat, opening, restoreStandalone);
}

async function openChat(chat) {
  const opening = ++navigation;
  alertAt(chatError);
  try {
    const sending = pending?.chat;
    const loaded = sameChat(sending, chat)
      ? sending : chat.id ? await request(`/api/conversations/${chat.id}`) : chat;
    if (opening !== navigation) return;
    active = loaded;
    if (loaded !== sending) {
      rememberProject(loaded.projectId);
      loaded.loadingFolder = Boolean(projectChat && loaded.projectId && !loaded.localProject);
    }
    prompt.value = "";
    resetAttachments();
    renderChat();
    prompt.focus();
    if (loaded !== sending) await loadProjectFolder(loaded, opening, false);
  } catch (error) {
    if (opening === navigation) alertAt(chatError, error.message);
  }
}

function historyRow(chat) {
  const open = navButton(chat.title, sameChat(chat, active), () => openChat(chat));
  if (!historyEnabled) return open;
  const row = document.createElement("div");
  row.className = "home-history-row";
  const options = document.createElement("details");
  options.className = "home-chat-options";
  options.name = "chat-options";
  const label = document.createElement("summary");
  label.textContent = "•••";
  label.setAttribute("aria-label", `Options for ${chat.title}`);
  const menu = document.createElement("div");
  menu.className = "home-chat-menu";
  const archive = navButton("Archive", false, async () => {
    options.open = false;
    if (await changeHistory(chat, "archive", chatError)) searchButton.focus();
  });
  archive.disabled = sameChat(chat, pending?.chat);
  menu.append(archive);
  if (!desktop) {
    const remove = navButton("Delete", false, () => {
      confirmDelete(chat);
    });
    remove.disabled = archive.disabled;
    menu.append(remove);
  }
  options.append(label, menu);
  row.append(open, options);
  return row;
}

function renderChat() {
  const project = currentProject();
  const projectHome = project && !active.id && !active.messages.length && pending?.chat !== active;
  title.textContent = projectHome ? project.name : active.title;
  projectBack.hidden = !project || projectHome;
  projectBack.textContent = project?.name ?? "";
  projectControls.hidden = !project;
  prompt.placeholder = project ? `Message ${project.name}` : "Message Kaia";
  projectsSection.hidden = !projectsEnabled || !projectLimits;
  searchButton.hidden = !historyEnabled;
  settingsButton.hidden = !historyEnabled;
  projectList.replaceChildren(...projects.map((item) =>
    navButton(item.name, item === project, () => startChat(item.id))));
  const generalChats = chats.filter(({ projectId, archived }) => !projectId && !archived);
  const inProject = project ? chats.filter(({ projectId, archived }) => projectId === project.id && !archived) : [];
  historyBlock.hidden = !generalChats.length;
  history.replaceChildren(...generalChats.map(historyRow));
  projectHistory.replaceChildren(...inProject.map(historyRow));
  projectChats.hidden = !projectHome || !inProject.length;
  transcript.replaceChildren();
  liveReply = null;
  if (!active.messages.length && pending?.chat !== active) {
    const empty = document.createElement("p");
    empty.className = "home-empty";
    empty.textContent = projectHome ? "Start a new chat" : "What can I help with?";
    transcript.append(empty);
  }
  for (const item of active.messages) appendMessage(item);
  if (pending?.chat === active) {
    appendMessage({ role: "user", content: pending.content, attachments: pending.attachments });
    liveReply = appendMessage({
      role: "assistant", model: pending.label,
      content: pending.partial || (active.localProject ? "Looking through the project…" :
        pending.searching ? "Searching the web…" : "Waiting for your home PC…"),
    });
  }
  renderDraftAttachments();
  renderLocalProject();
}

function renderLocalProject() {
  const folder = active.localProject;
  const draft = active.localDraft;
  localProjectControls.hidden = !projectChat;
  chooseLocalFolder.disabled = Boolean(pending) || localBusy || active.loadingFolder;
  chooseLocalFolder.textContent = folder ? folder.name : "Choose project folder";
  chooseLocalFolder.title = folder?.path ?? "";
  chooseLocalFolder.setAttribute("aria-label", folder ? `Change project folder from ${folder.name}` : "Choose project folder");
  localReview.hidden = !projectChat || !draft;
  localReviewFile.textContent = draft?.name ?? "";
  localReviewUrl.hidden = !draft?.url;
  localReviewUrl.textContent = draft?.url ?? "";
  localReviewDiff.hidden = Boolean(draft?.url);
  localReviewDiff.replaceChildren(...(draft?.lines ?? []).map(({ kind, text }) => {
    const line = document.createElement("span");
    line.className = "home-diff-line";
    line.dataset.kind = kind;
    line.textContent = `${kind === "add" ? "+" : kind === "remove" ? "−" : " "} ${text}`;
    return line;
  }));
  localApply.textContent = draft?.url ? "Download" : "Apply change";
  localApply.disabled = localDiscard.disabled = Boolean(pending) || localBusy;
}

chooseLocalFolder.addEventListener("click", async () => {
  if (!projectChat || pending || localBusy) return;
  const generation = signInGeneration;
  const view = navigation;
  localBusy = true;
  renderLocalProject();
  updateSend();
  try {
    const { data, error } = await projectChat.chooseFolder(active.projectId);
    if (generation !== signInGeneration || view !== navigation) return;
    if (error) throw Error(error);
    if (data) startChat(active.projectId, data);
  } catch (error) {
    if (generation === signInGeneration && view === navigation) alertAt(chatError, error.message);
  } finally {
    localBusy = false;
    renderLocalProject();
    updateSend();
  }
});

async function resolveLocalChange(apply) {
  const chat = active;
  const draft = chat.localDraft;
  if (!projectChat || !draft || localBusy || pending) return;
  const generation = signInGeneration;
  localBusy = true;
  alertAt(chatError);
  renderLocalProject();
  updateSend();
  try {
    const action = apply ? projectChat.apply : projectChat.discard;
    const { data, error } = await action(chat.localProject.id, draft.id);
    if (generation !== signInGeneration) return;
    if (error) throw Error(error);
    chat.localDraft = data.draft;
    const content = !apply ? "Change discarded." :
      draft.url ? `Downloaded ${draft.name}.` : `Applied the change to ${draft.name}.`;
    chat.messages.push({ role: "assistant", content });
    save();
  } catch (error) {
    if (generation === signInGeneration && active === chat) alertAt(chatError, error.message);
  } finally {
    localBusy = false;
    if (generation === signInGeneration) renderChat();
  }
}

localApply.addEventListener("click", () => resolveLocalChange(true));
localDiscard.addEventListener("click", () => resolveLocalChange(false));

function supportsImages() {
  return imageModels.includes(model.value);
}

function updateSend() {
  send.disabled = Boolean(pending) || localBusy || active.loadingFolder || readingAttachments || !prompt.value.trim();
}

function updateAttachmentOptions() {
  webSearchPick.hidden = desktop || !webSearchAvailable;
  webSearchPick.disabled = Boolean(pending);
  attachmentMenu.hidden = Boolean(active.localProject) || (!attachmentLimits && webSearchPick.hidden);
  attachmentMenu.querySelector("summary").setAttribute("aria-label", webSearchPick.hidden ? "Add attachments" : "Add files or tools");
  attachmentPick.hidden = !attachmentLimits;
  const limitsText = root.querySelector("[data-attach-limits]");
  limitsText.hidden = !attachmentLimits;
  if (!attachmentLimits) return;
  const { textExtensions, imageExtensions, textBytes, imageBytes, files, images } = attachmentLimits;
  const vision = supportsImages();
  attachmentInput.accept = [...textExtensions, ...(vision ? imageExtensions : [])].join(",");
  attachmentPick.textContent = vision ? "Add photos & files" : "Add files";
  attachmentPick.disabled = readingAttachments || Boolean(pending);
  limitsText.textContent =
    `Up to ${files} files. UTF-8 text files up to ${textBytes / 1024} KB each.` +
    (vision ? ` Up to ${images} PNG or JPEG images, ${imageBytes / (1024 * 1024)} MB each.` : "");
}

function attachmentChip(file, remove) {
  const chip = document.createElement("span");
  chip.className = "home-attachment-chip";
  const name = document.createElement("span");
  name.textContent = file.name;
  chip.append(name);
  if (remove) {
    const button = navButton("×", false, remove);
    button.setAttribute("aria-label", `Remove ${file.name}`);
    chip.append(button);
  }
  return chip;
}

function renderDraftAttachments() {
  composerSelections.hidden = !draftAttachments.length && !webSearchSelected;
  clearWebSearch.hidden = !webSearchSelected;
  draftFiles.hidden = !draftAttachments.length;
  draftFiles.replaceChildren(...draftAttachments.map((file) => attachmentChip(file, () => {
    draftAttachments = draftAttachments.filter((item) => item !== file);
    renderDraftAttachments();
    prompt.focus();
  })));
  updateAttachmentOptions();
  updateSend();
}

function resetAttachments() {
  attachmentDraft++;
  draftAttachments = [];
  readingAttachments = false;
  attachmentMenu.open = false;
  attachmentInput.value = "";
  webSearchSelected = false;
}

const fileExtension = (name) => name.slice(Math.max(name.lastIndexOf("."), 0)).toLowerCase();

async function encodeAttachment(file, kind, limits) {
  const isImage = kind === "image";
  const max = isImage ? limits.imageBytes : limits.textBytes;
  if (!file.size) throw new Error(`“${file.name}” is empty.`);
  if (file.size > max) {
    throw new Error(`“${file.name}” exceeds the ${max / (isImage ? 1024 * 1024 : 1024)} ${isImage ? "MB" : "KB"} limit.`);
  }
  if (isImage) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error(`“${file.name}” is not a readable PNG or JPEG image.`);
    }
    const pixels = bitmap.width * bitmap.height;
    bitmap.close();
    if (pixels > limits.imagePixels) throw new Error(`“${file.name}” exceeds the 16-megapixel image limit.`);
  } else {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (!text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text)) throw new Error();
    } catch {
      throw new Error(`“${file.name}” must contain readable UTF-8 text.`);
    }
  }
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",", 2)[1]);
    reader.onerror = reader.onabort = () => reject(new Error(`“${file.name}” could not be read.`));
    reader.readAsDataURL(file);
  });
  return { name: file.name, kind, data };
}

async function addAttachments(files) {
  const limits = attachmentLimits;
  if (!files.length || !limits || pending || readingAttachments || active.localProject) return;
  const draft = attachmentDraft;
  try {
    alertAt(chatError);
    if (draftAttachments.length + files.length > limits.files) {
      throw new Error(`Attach up to ${limits.files} files per message.`);
    }
    const kinds = files.map(({ name }) => {
      const extension = fileExtension(name);
      if (limits.imageExtensions.includes(extension)) return "image";
      if (limits.textExtensions.includes(extension)) return "text";
      throw new Error(`“${name}” is an unsupported file type.`);
    });
    if (kinds.includes("image") && !supportsImages()) {
      throw new Error("Choose a model with image support to attach PNG or JPEG files.");
    }
    if ([...draftAttachments.map(({ kind }) => kind), ...kinds].filter((kind) => kind === "image").length > limits.images) {
      throw new Error(`Attach up to ${limits.images} images per message.`);
    }
    readingAttachments = true;
    renderDraftAttachments();
    const added = await Promise.all(files.map((file, index) => encodeAttachment(file, kinds[index], limits)));
    if (draft === attachmentDraft) draftAttachments.push(...added);
  } catch (error) {
    if (draft === attachmentDraft) alertAt(chatError, error.message);
  } finally {
    if (draft === attachmentDraft) {
      readingAttachments = false;
      renderDraftAttachments();
      prompt.focus();
    }
  }
}

attachmentPick.addEventListener("click", () => {
  attachmentInput.click();
  attachmentMenu.open = false;
});
webSearchPick.addEventListener("click", () => {
  webSearchSelected = true;
  attachmentMenu.open = false;
  renderDraftAttachments();
  prompt.focus();
});
clearWebSearch.addEventListener("click", () => {
  webSearchSelected = false;
  renderDraftAttachments();
  prompt.focus();
});
attachmentInput.addEventListener("change", () => {
  const files = [...attachmentInput.files];
  attachmentInput.value = "";
  addAttachments(files);
});
model.addEventListener("change", updateAttachmentOptions);
compose.addEventListener("dragover", (event) => {
  if (attachmentLimits && event.dataTransfer.types.includes("Files")) event.preventDefault();
});
compose.addEventListener("drop", (event) => {
  if (!attachmentLimits || !event.dataTransfer.files.length) return;
  event.preventDefault();
  if (!desktop || event.shiftKey) addAttachments([...event.dataTransfer.files]);
});
prompt.addEventListener("paste", (event) => {
  if (!attachmentLimits || active.localProject) return;
  const images = [...event.clipboardData.files].filter(({ type }) => type.startsWith("image/"));
  if (!images.length) return;
  event.preventDefault();
  addAttachments(images);
});

const searchPhrase = (text) => text.trim().normalize("NFC").toLowerCase();

function searchChats() {
  const generation = ++searchGeneration;
  const query = searchQuery.value.trim();
  clearTimeout(searchTimer);
  alertAt(searchError);
  searchResults.replaceChildren();
  searchStatus.textContent = query ? "Searching…" : "";
  if (!query) return;
  searchTimer = setTimeout(async () => {
    try {
      const { conversations } = await request("/api/conversations/search", { query });
      if (!searchDialog.open || generation !== searchGeneration) return;
      const phrase = searchPhrase(query);
      const local = chats.filter((chat) => !chat.id && [chat.title, ...chat.messages.map(({ content }) => content)]
        .some((text) => searchPhrase(text).includes(phrase)));
      const matches = [...conversations, ...local];
      searchStatus.textContent = matches.length ? "" : "No chats found.";
      searchResults.replaceChildren(...matches.map((chat) => {
        const row = document.createElement("div");
        row.className = "home-search-result";
        row.append(navButton(chat.title, false, () => {
          searchDialog.close();
          openChat(chat);
        }));
        if (chat.archived) {
          const tag = document.createElement("span");
          tag.className = "home-caption";
          tag.textContent = "Archived";
          row.append(tag);
        }
        return row;
      }));
    } catch (error) {
      if (searchDialog.open && generation === searchGeneration) {
        searchStatus.textContent = "";
        alertAt(searchError, error.message);
      }
    }
  }, 175);
}

function openSearch() {
  if (searchDialog.open) return;
  searchQuery.value = "";
  searchChats();
  searchDialog.showModal();
}

searchButton.addEventListener("click", openSearch);
searchQuery.addEventListener("input", searchChats);
searchDialog.addEventListener("close", () => {
  searchGeneration++;
  clearTimeout(searchTimer);
});
document.addEventListener("keydown", (event) => {
  if (desktop || !historyEnabled || chatScreen.hidden || root.querySelector("dialog[open]")) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openSearch();
  }
});

function renderArchive() {
  const phrase = searchPhrase(archiveQuery.value);
  const matches = [...archivedChats, ...chats.filter(({ id, archived }) => !id && archived)]
    .filter(({ title }) => searchPhrase(title).includes(phrase));
  archiveStatus.textContent = matches.length ? "" : phrase ? "No matching chats." : "No archived chats.";
  archiveList.replaceChildren(...matches.map((chat) => {
    const row = document.createElement("div");
    row.className = "home-archive-row";
    const open = navButton(chat.title, false, () => {
      historySettings.close();
      openChat(chat);
    });
    const restore = navButton("Unarchive", false, async () => {
      if (await changeHistory(chat, "unarchive", archiveError)) archiveQuery.focus();
    });
    const remove = navButton("Delete", false, () => confirmDelete(chat));
    restore.setAttribute("aria-label", `Unarchive ${chat.title}`);
    remove.setAttribute("aria-label", `Delete ${chat.title}`);
    restore.disabled = remove.disabled = sameChat(chat, pending?.chat);
    row.append(open, restore, remove);
    return row;
  }));
}

settingsButton.addEventListener("click", () => {
  archiveButton.hidden = false;
  archivePanel.hidden = true;
  root.querySelector("#history-settings-title").textContent = "Settings";
  historySettings.showModal();
});
archiveButton.addEventListener("click", async () => {
  const generation = signInGeneration;
  archiveButton.hidden = true;
  archivePanel.hidden = false;
  root.querySelector("#history-settings-title").textContent = "Archived chats";
  archiveQuery.value = "";
  archivedChats = [];
  archiveQuery.focus();
  alertAt(archiveError);
  archiveStatus.textContent = "Loading…";
  archiveList.replaceChildren();
  try {
    const { conversations } = await request("/api/conversations/archived");
    if (generation !== signInGeneration || !historySettings.open || archivePanel.hidden) return;
    archivedChats = conversations;
    renderArchive();
  } catch (error) {
    if (generation !== signInGeneration) return;
    archiveStatus.textContent = "";
    alertAt(archiveError, error.message);
  }
});
archiveQuery.addEventListener("input", renderArchive);

function confirmDelete(chat) {
  if (historyBusy) return;
  deletingChat = chat;
  root.querySelector("[data-delete-copy]").textContent = `“${chat.title}” will be permanently deleted.`;
  alertAt(deleteError);
  deleteDialog.showModal();
}

async function changeHistory(chat, action, errorArea) {
  if (historyBusy) return false;
  historyBusy = true;
  const generation = signInGeneration;
  const alreadyListed = new Set(chats.map(({ id }) => id));
  alertAt(errorArea);
  try {
    if (chat.id) {
      const changed = await request(`/api/conversations/${chat.id}/${action}`, {});
      if (generation !== signInGeneration) return false;
      const serverIds = new Set(changed.conversations.map(({ id }) => id));
      const completedWhileWaiting = chats.filter(({ id }) => id && !alreadyListed.has(id) && !serverIds.has(id));
      chats = [...completedWhileWaiting, ...changed.conversations, ...chats.filter(({ id }) => !id)];
      archivedChats = changed.archived;
    } else {
      chat.archived = action === "archive";
      if (action === "delete") chats = chats.filter((item) => item !== chat);
      save();
    }
    if (action === "delete") navigation++;
    if (sameChat(active, chat)) {
      active.archived = action === "archive";
      if (action === "delete") {
        active = blank(active.projectId);
        prompt.value = "";
        resetAttachments();
      }
    }
    if (searchDialog.open) searchChats();
    if (historySettings.open && !archivePanel.hidden) renderArchive();
    renderChat();
    return true;
  } catch (error) {
    if (generation === signInGeneration) alertAt(errorArea, error.message);
    return false;
  } finally {
    historyBusy = false;
  }
}

deleteForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const chat = deletingChat;
  const submit = deleteForm.querySelector('[type="submit"]');
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    if (await changeHistory(chat, "delete", deleteError)) {
      deleteDialog.close();
      if (historySettings.open) archiveQuery.focus();
      else searchButton.focus();
    }
  } finally {
    submit.disabled = false;
  }
});

function renderMemoryHelp() {
  root.querySelector("[data-memory-help]").textContent = projectForm.elements.memory.value === "project-only"
    ? "Chats can reference other chats in this project. Outside chats cannot reference them."
    : "Chats can reference other chats across Kaia, except chats in projects using project-only memory.";
}

function openProjectSettings(project) {
  editingProject = project;
  chosenProjectSource = null;
  projectForm.reset();
  alertAt(projectError);
  projectForm.elements.name.value = project?.name ?? "";
  projectForm.elements.memory.value = project?.memory ?? "default";
  projectForm.elements.instructions.value = project?.instructions ?? "";
  root.querySelector("[data-project-instructions]").hidden = !project;
  newProjectSource.hidden = !projectChat || Boolean(project);
  newProjectFolder.textContent = "Add a folder on this computer";
  root.querySelector("#project-dialog-title").textContent = project ? "Project settings" : "Create project";
  projectSave.textContent = project ? "Save" : "Create project";
  renderMemoryHelp();
  projectDialog.showModal();
}

pickProjectSource.addEventListener("click", async () => {
  const generation = signInGeneration;
  pickProjectSource.disabled = projectSave.disabled = true;
  alertAt(projectError);
  try {
    const { data, error } = await projectChat.pickSource();
    if (generation !== signInGeneration || !projectDialog.open) return;
    if (error) throw Error(error);
    if (data) {
      chosenProjectSource = data.id;
      newProjectFolder.textContent = data.path;
    }
  } catch (error) {
    if (generation === signInGeneration) alertAt(projectError, error.message);
  } finally {
    pickProjectSource.disabled = projectSave.disabled = false;
  }
});

function cacheProject(project) {
  if (projects.some(({ id }) => id === project.id)) {
    projects = projects.map((item) => item.id === project.id ? project : item);
  } else {
    projects.unshift(project);
  }
}

root.querySelector("[data-project-new]").addEventListener("click", () => openProjectSettings());
root.querySelector("[data-project-edit]").addEventListener("click", (event) => {
  event.target.closest("details").open = false;
  openProjectSettings(currentProject());
});
projectBack.addEventListener("click", () => startChat(active.projectId));
projectForm.elements.memory.addEventListener("change", renderMemoryHelp);
for (const button of root.querySelectorAll("[data-close-dialog]")) {
  button.addEventListener("click", () => button.closest("dialog").close());
}

projectForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (projectSave.disabled) return;
  const original = editingProject;
  const generation = signInGeneration;
  projectSave.disabled = true;
  alertAt(projectError);
  try {
    const values = Object.fromEntries(new FormData(projectForm));
    let created;
    if (projectChat && !original) {
      const result = await projectChat.createProject(values, chosenProjectSource);
      if (generation !== signInGeneration) return;
      if (result.error) throw Error(result.error);
      if (!result.data) return;
      created = result.data;
    }
    const project = created?.project ?? await request(original ? `/api/projects/${original.id}/settings` : "/api/projects", values);
    if (generation !== signInGeneration) return;
    cacheProject(project);
    projectDialog.close();
    if (original) renderChat();
    else {
      await startChat(project.id, created?.folder);
      if (created?.warning) alertAt(chatError, created.warning);
    }
  } catch (error) {
    alertAt(projectError, error.message);
  } finally {
    projectSave.disabled = false;
  }
});

function renderSources() {
  const project = projects.find(({ id }) => id === sourceProjectId);
  filePicker.disabled = sourcesBusy || !projectLimits || !project || project.sources.length >= projectLimits.files;
  sourcesList.replaceChildren(...(project?.sources ?? []).map(({ id, name }) => {
    const row = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = name;
    const remove = navButton("Remove", false, () =>
      changeSources(() => request(`/api/projects/${project.id}/sources/${id}/remove`, {})));
    remove.setAttribute("aria-label", `Remove ${name}`);
    remove.disabled = sourcesBusy;
    row.append(label, remove);
    return row;
  }));
}

root.querySelector("[data-project-sources]").addEventListener("click", () => {
  sourceProjectId = active.projectId;
  alertAt(sourcesError);
  renderSources();
  sourcesDialog.showModal();
});

async function changeSources(update) {
  if (sourcesBusy) return;
  const generation = signInGeneration;
  sourcesBusy = true;
  alertAt(sourcesError);
  renderSources();
  try {
    const project = await update();
    if (generation === signInGeneration) cacheProject(project);
  } catch (error) {
    if (generation === signInGeneration) alertAt(sourcesError, error.message);
  } finally {
    sourcesBusy = false;
    renderSources();
  }
}

filePicker.addEventListener("change", () => {
  const files = [...filePicker.files];
  const id = sourceProjectId;
  filePicker.value = "";
  if (!files.length) return;
  changeSources(async () => {
    const project = projects.find((item) => item.id === id);
    if (files.length + project.sources.length > projectLimits.files) {
      throw new Error(`Each project supports up to ${projectLimits.files} files.`);
    }
    const uploads = await Promise.all(files.map(async (file) => {
      if (file.size > projectLimits.bytes) throw new Error(`“${file.name}” is larger than ${projectLimits.bytes / 1024} KB.`);
      let content;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      } catch {
        throw new Error(`“${file.name}” must contain readable UTF-8 text.`);
      }
      return { name: file.name, content };
    }));
    return request(`/api/projects/${id}/sources`, { files: uploads });
  });
});

function webSourceLink(source, label) {
  const url = URL.parse(source.url);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    return document.createTextNode(label);
  }
  const link = document.createElement("a");
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = label;
  return link;
}

function openWebSources(sources) {
  webSourcesList.replaceChildren(...sources.map((source) => {
    const item = document.createElement("li");
    item.append(webSourceLink(source, source.title));
    return item;
  }));
  webSources.showModal();
}

function appendMessage(message, target = transcript) {
  const element = document.createElement("div");
  element.className = "home-message";
  element.dataset.role = message.role;
  if (message.model) {
    const label = document.createElement("span");
    label.className = "home-author";
    label.textContent = message.model;
    element.append(label);
  }
  if (message.attachments?.length) {
    const files = document.createElement("div");
    files.className = "home-attachment-list";
    files.append(...message.attachments.map((file) => attachmentChip(file)));
    element.append(files);
  }
  const paragraph = document.createElement("p");
  const sources = message.search?.sources ?? [];
  if (sources.length) {
    const lookup = new Map(sources.map((source) => [source.id, source]));
    const parts = message.content.split(/(\[\d+\])/g);
    paragraph.append(...parts.map((part, index) => {
      const source = index % 2 ? lookup.get(Number(part.slice(1, -1))) : undefined;
      if (!source) return document.createTextNode(part);
      const link = webSourceLink(source, part);
      if (link instanceof HTMLAnchorElement) {
        link.className = "home-citation";
        link.title = source.title;
        link.setAttribute("aria-label", `Source ${source.id} · ${source.title}`);
      }
      return link;
    }));
  } else {
    paragraph.textContent = message.content;
  }
  element.append(paragraph);
  if (sources.length && !desktop) {
    const button = navButton("Sources", false, () => openWebSources(sources));
    button.className = "home-view-sources";
    element.append(button);
  } else if (message.search?.status === "empty" || message.search?.status === "unavailable") {
    const notice = document.createElement("p");
    notice.className = "home-caption";
    notice.textContent = message.search.status === "empty" ? "Web search found no sources." : "Web search was unavailable.";
    element.append(notice);
  }
  target.append(element);
  return paragraph;
}

signIn.addEventListener("submit", async (event) => {
  event.preventDefault();
  alertAt(loginError);
  loginButton.disabled = true;
  try {
    await request("/api/login", { email: email.value, password: password.value });
    password.value = "";
    await showChat(await request("/api/session"));
    if (!chatScreen.hidden) prompt.focus();
  } catch (error) {
    alertAt(loginError, error.message);
  } finally {
    loginButton.disabled = false;
  }
});

for (const logout of root.querySelectorAll("[data-logout]")) logout.addEventListener("click", async () => {
  try {
    await request("/api/logout", {});
    try { sessionStorage.removeItem(historyKey); } catch {}
    password.value = "";
    prompt.value = "";
    alertAt(loginError);
    showSignIn();
    password.focus();
  } catch (error) {
    alertAt(passwordScreen.hidden ? chatError : passwordError, error.message);
  }
});

root.querySelector("[data-new]").addEventListener("click", () => startChat());

prompt.addEventListener("input", updateSend);
prompt.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!send.disabled) compose.requestSubmit();
  }
});

async function getAnswer(id, item) {
  const deadline = Date.now() + 250_000;
  while (Date.now() < deadline && pending === item) {
    let result;
    try {
      result = await request(`/api/chat/${id}`);
    } catch (error) {
      if (!(error instanceof TypeError) && !error.retryable) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1300));
      continue;
    }
    if (result.state === "complete") return result;
    if (result.state === "error") throw new Error(result.error);
    if (result.searching && !item.searching) {
      item.searching = true;
      if (liveReply && active === item.chat && !item.partial) liveReply.textContent = "Searching the web…";
    }
    if (typeof result.partial === "string" && result.partial !== item.partial) {
      item.partial = result.partial;
      if (liveReply && active === item.chat) liveReply.textContent = result.partial;
    }
    await new Promise((resolve) => setTimeout(resolve, 900));
  }
  throw new Error("The home PC took too long to respond. Try again shortly.");
}

function addTurn(chat, content, answer, label, attachments, search) {
  if (!chat.messages.length) chat.title = content.length > 30 ? content.slice(0, 29) + "…" : content;
  chat.messages.push({ role: "user", content, attachments }, { role: "assistant", model: label, content: answer, search });
  chats = [
    ...(!chat.id || !chat.archived ? [chat] : []),
    ...chats.filter((saved) => !sameChat(saved, chat)),
  ];
  if (!projectsEnabled) chats = chats.slice(0, 12);
  save();
}

compose.addEventListener("submit", async (event) => {
  event.preventDefault();
  const content = prompt.value.trim();
  if (pending || localBusy || active.loadingFolder || readingAttachments || !content) return;
  if (!supportsImages() && draftAttachments.some(({ kind }) => kind === "image")) {
    return alertAt(chatError, "Choose a model with image support to send the attached images.");
  }
  const item = {
    chat: active, content, attachments: draftAttachments, label: model.selectedOptions[0].text,
    webSearch: webSearchSelected, searching: webSearchSelected,
  };
  const modelId = model.value;
  pending = item;
  prompt.value = "";
  resetAttachments();
  alertAt(chatError);
  renderChat();
  try {
    if (item.chat.localProject) {
      if (!projectChat) throw Error("Open Kaia Desktop to work on local files.");
      const context = item.chat.messages.slice(-4).map(({ role, content }) => `${role}: ${content}`).join("\n");
      const sourceRequest = /^download source\s+(\d+)(\s+as\s+.+)?$/i.exec(content);
      let task = content;
      if (sourceRequest) {
        const [, number, name = ""] = sourceRequest;
        const lastSearch = item.chat.messages.findLast(({ search }) => search?.sources?.length);
        const source = lastSearch?.search.sources.find(({ id }) => id === Number(number));
        if (!source) throw Error("Use a source from the latest web search or enter its direct HTTPS link.");
        task = `Download <${source.url}>${name}`;
      }
      const { data, error } = await projectChat.propose(item.chat.localProject.id, modelId, task, context);
      if (pending !== item) return;
      if (error) throw Error(error);
      item.chat.localDraft = data.draft;
      addTurn(item.chat, content, data.answer, item.label, undefined, data.search);
      return;
    }
    const messages = item.chat.id ? [] : item.chat.messages.slice(-12).map(({ role, content }) => ({ role, content }));
    const scope = projectsEnabled ? {
      conversationId: item.chat.id ?? null, projectId: item.chat.projectId ?? null,
      ...(!item.chat.id && item.chat.archived && { archived: true }),
    } : {};
    const { id, conversationId, attachments } = await request("/api/chat", {
      model: modelId, ...scope, messages: [...messages, { role: "user", content }],
      ...(item.webSearch && { webSearch: true }),
      ...(item.attachments.length && { attachments: item.attachments.map(({ name, data }) => ({ name, data })) }),
    });
    const { reply, archived, search } = await getAnswer(id, item);
    if (pending !== item) return;
    if (conversationId) {
      item.chat.id = conversationId;
      if (typeof archived === "boolean") item.chat.archived = archived;
    }
    addTurn(item.chat, content, reply, item.label, attachments, search);
  } catch (error) {
    if (active === item.chat && !chatScreen.hidden) {
      if (!prompt.value) prompt.value = content;
      draftAttachments = item.attachments;
      webSearchSelected = item.webSearch;
      alertAt(chatError, error.message);
    }
  } finally {
    if (pending === item) {
      pending = null;
      renderChat();
      if (historySettings.open && !archivePanel.hidden) renderArchive();
      if (searchDialog.open) searchChats();
    }
  }
});

try {
  const session = await request("/api/session");
  if (session.signedIn) await showChat(session);
  else showSignIn(session);
} catch {
  showSignIn();
  alertAt(loginError, "Kaia could not connect. Try refreshing the page.");
}
