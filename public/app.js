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
const status = root.querySelector("[data-status]");
const historyKey = "home-ai-chats";
const passwordScreen = root.querySelector('[data-screen="password"]');
const passwordForm = root.querySelector("[data-password-form]");
const passwordError = root.querySelector("[data-password-error]");
const passwordRequired = root.querySelector("[data-password-required]");
const changeButton = root.querySelector("[data-account-open]");
const accountBack = root.querySelector("[data-account-back]");
const accountStatus = root.querySelector("[data-account-status]");
let emailLogin = false;

const blank = () => ({ title: "New chat", messages: [] });
let chats = [];
let active = blank();
let pending = null;
let liveReply;
let statusTimer;
let buildTimer;
let currentBuild;
const buildButton = root.querySelector("[data-build-toggle]");
const buildPanel = root.querySelector("[data-build-panel]");
const chatPanel = compose.closest(".home-flow");
const buildForm = root.querySelector("[data-build-form]");
const buildState = root.querySelector("[data-build-state]");
const buildError = root.querySelector("[data-build-error]");
const buildChecks = root.querySelector("[data-build-checks]");
const buildFiles = root.querySelector("[data-build-files]");
const buildPublish = root.querySelector("[data-build-publish]");
const buildDeploy = root.querySelector("[data-build-deploy]");
const buildDiscard = root.querySelector("[data-build-discard]");
const buildLink = root.querySelector("[data-build-link]");

async function refreshBuild() {
  const state = await request("/api/build");
  buildButton.hidden = !state.enabled;
  if (buildPanel.hidden) return;
  const job = state.job;
  const fingerprint = JSON.stringify([job?.id, job?.state, job?.stage, job?.check, state.canPublish]);
  if (fingerprint === buildPanel.dataset.fingerprint) return;
  buildPanel.dataset.fingerprint = fingerprint;
  if (currentBuild !== job?.id) buildChecks.open = false;
  currentBuild = job?.id;
  const openPullRequest = job?.state === "published" && Boolean(job.number);
  buildForm.hidden = ["queued", "running", "review"].includes(job?.state) || openPullRequest;
  const activity = ({
    checkout: "Preparing the worktree…", editing: "Inspecting files and editing…",
    testing: "Running checks…", repairing: "Fixing failed checks…",
  })[job?.stage];
  buildState.textContent = ({
    queued: "Waiting for the coding worker…", running: activity ?? "Kaia is preparing the change…",
    review: state.canPublish ? "Review the patch, then open a pull request." : "Patch ready for review. Connect the Kaia GitHub App to publish it.",
    published: openPullRequest ? "Pull request opened. Deploy change is available after GitHub tests pass." : "Draft pull request opened.",
    merged: "Merged to main. Railway will deploy it automatically.",
    error: job?.error,
  })[job?.state] ?? "";
  buildChecks.hidden = !job?.check;
  if (job?.check) {
    const { status, attempt, output } = job.check;
    const label = ({ running: "Tests running", passed: "Tests passed", failed: "Tests failed", unavailable: "Tests unavailable" })[status];
    buildChecks.querySelector("summary").textContent = `${label} · Attempt ${attempt}`;
    buildChecks.querySelector("pre").textContent = `node --check public/app.js && node --test${output ? `\n\n${output}` : ""}`;
    if (job.state === "error") buildChecks.open = true;
  }
  buildFiles.replaceChildren();
  for (const { path, content } of job?.changes ?? []) {
    const detail = document.createElement("details");
    const heading = document.createElement("summary");
    heading.textContent = path;
    const code = document.createElement("pre");
    code.textContent = content;
    detail.append(heading, code);
    buildFiles.append(detail);
  }
  buildPublish.hidden = job?.state !== "review" || !state.canPublish;
  buildDeploy.hidden = !openPullRequest || !state.canPublish;
  buildDiscard.hidden = !["queued", "running", "review"].includes(job?.state) && !(openPullRequest && state.canPublish);
  buildDiscard.textContent = openPullRequest ? "Close pull request" : "Discard build";
  buildLink.hidden = !job?.url || !job.url.startsWith("https://github.com/MilakTheEngineer/Kaia/pull/");
  if (!buildLink.hidden) buildLink.href = job.url;
}

function closeBuild() {
  clearInterval(buildTimer);
  buildPanel.hidden = true;
  chatPanel.hidden = false;
  buildButton.textContent = "Build";
}

async function buildAction(path, body) {
  alertAt(buildError);
  try {
    await request(path, body);
    await refreshBuild();
    return true;
  } catch (error) {
    alertAt(buildError, error.message);
    return false;
  }
}

buildButton.addEventListener("click", async () => {
  if (!buildPanel.hidden) return closeBuild();
  buildPanel.hidden = false;
  chatPanel.hidden = true;
  buildButton.textContent = "Chat";
  const refresh = () => refreshBuild().catch((error) => alertAt(buildError, error.message));
  await refresh();
  if (!buildPanel.hidden) buildTimer = setInterval(refresh, 2500);
});
buildForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (await buildAction("/api/build", { task: buildForm.elements.task.value })) buildForm.reset();
});
buildPublish.addEventListener("click", () => buildAction("/api/build/publish", { id: currentBuild }));
buildDeploy.addEventListener("click", () => buildAction("/api/build/deploy", { id: currentBuild }));
buildDiscard.addEventListener("click", () => buildAction("/api/build/discard", { id: currentBuild }));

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
    sessionStorage.setItem(historyKey, JSON.stringify(chats.slice(0, 12)));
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
  if (session) emailLogin = session.emailLogin === true;
  clearInterval(statusTimer);
  closeBuild();
  buildButton.hidden = true;
  chatScreen.hidden = true;
  passwordScreen.hidden = true;
  passwordForm.reset();
  signInScreen.hidden = false;
  chats = [];
  active = blank();
  pending = null;
  email.closest("label").hidden = !emailLogin;
  email.disabled = !emailLogin;
  email.required = emailLogin;
  root.querySelector("[data-password-label]").textContent = emailLogin ? "Password" : "Access key";
  password.disabled = false;
  loginButton.disabled = false;
}

function showChat(session) {
  emailLogin = session.emailLogin === true;
  if (session.mustChangePassword) return showPassword(true);
  changeButton.hidden = !emailLogin;
  model.replaceChildren(...session.models.map(({ label, id }) => new Option(label, id)));
  chats = getHistory();
  active = chats[0] ?? blank();
  signInScreen.hidden = true;
  passwordScreen.hidden = true;
  chatScreen.hidden = false;
  renderStatus(session.online);
  renderChat();
  clearInterval(statusTimer);
  statusTimer = setInterval(updateStatus, 6000);
  refreshBuild().catch(() => {});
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
    if (!passwordRequired.hidden) showChat(await request("/api/session"));
    else {
      passwordScreen.hidden = true;
      chatScreen.hidden = false;
    }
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
    renderStatus((await request("/api/status")).online);
  } catch {
    status.dataset.online = "false";
    status.textContent = "Connection unavailable";
  }
}

function renderChat() {
  title.textContent = active.title;
  historyBlock.hidden = !chats.length;
  history.replaceChildren();
  for (const chat of chats) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = chat.title;
    if (chat === active) button.setAttribute("aria-current", "true");
    button.addEventListener("click", () => {
      active = chat;
      alertAt(chatError);
      renderChat();
      history.querySelector('[aria-current="true"]').focus();
    });
    history.append(button);
  }
  transcript.replaceChildren();
  liveReply = null;
  if (!active.messages.length && pending?.chat !== active) {
    const empty = document.createElement("p");
    empty.className = "home-empty";
    empty.textContent = "What can I help with?";
    transcript.append(empty);
  }
  for (const item of active.messages) appendMessage(item);
  if (pending?.chat === active) {
    appendMessage({ role: "user", content: pending.content });
    liveReply = appendMessage({ role: "assistant", model: pending.label, content: pending.partial || "Waiting for your home PC…" });
  }
  send.disabled = Boolean(pending) || !prompt.value.trim();
}

function appendMessage(message) {
  const element = document.createElement("div");
  element.className = "home-message";
  element.dataset.role = message.role;
  if (message.model) {
    const label = document.createElement("span");
    label.className = "home-author";
    label.textContent = message.model;
    element.append(label);
  }
  const paragraph = document.createElement("p");
  paragraph.textContent = message.content;
  element.append(paragraph);
  transcript.append(element);
  return paragraph;
}

signIn.addEventListener("submit", async (event) => {
  event.preventDefault();
  alertAt(loginError);
  loginButton.disabled = true;
  try {
    await request("/api/login", { email: email.value, password: password.value });
    password.value = "";
    showChat(await request("/api/session"));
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

root.querySelector("[data-new]").addEventListener("click", () => {
  closeBuild();
  active = blank();
  prompt.value = "";
  alertAt(chatError);
  renderChat();
  prompt.focus();
});

prompt.addEventListener("input", () => { send.disabled = Boolean(pending) || !prompt.value.trim(); });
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
    if (result.state === "complete") return result.reply;
    if (result.state === "error") throw new Error(result.error);
    if (typeof result.partial === "string" && result.partial !== item.partial) {
      item.partial = result.partial;
      if (liveReply && active === item.chat) liveReply.textContent = result.partial;
    }
    await new Promise((resolve) => setTimeout(resolve, 900));
  }
  throw new Error("The home PC took too long to respond. Try again shortly.");
}

compose.addEventListener("submit", async (event) => {
  event.preventDefault();
  const content = prompt.value.trim();
  if (pending || !content) return;
  const item = { chat: active, content, label: model.selectedOptions[0].text };
  const modelId = model.value;
  pending = item;
  prompt.value = "";
  alertAt(chatError);
  renderChat();
  try {
    const messages = item.chat.messages.slice(-12).map(({ role, content }) => ({ role, content }));
    const { id } = await request("/api/chat", { model: modelId, messages: [...messages, { role: "user", content }] });
    const reply = await getAnswer(id, item);
    if (pending !== item) return;
    if (!item.chat.messages.length) {
      item.chat.title = content.length > 30 ? content.slice(0, 29) + "…" : content;
    }
    item.chat.messages.push({ role: "user", content }, { role: "assistant", model: item.label, content: reply });
    chats = [item.chat, ...chats.filter((chat) => chat !== item.chat)].slice(0, 12);
    save();
  } catch (error) {
    if (active === item.chat && !chatScreen.hidden) {
      if (!prompt.value) prompt.value = content;
      alertAt(chatError, error.message);
    }
  } finally {
    if (pending === item) {
      pending = null;
      renderChat();
    }
  }
});

try {
  const session = await request("/api/session");
  if (session.signedIn) showChat(session);
  else showSignIn(session);
} catch {
  showSignIn();
  alertAt(loginError, "Kaia could not connect. Try refreshing the page.");
}
