const find = (selector) => document.querySelector(selector);
const api = window.kaiaWorkspace;
const folder = find("[data-folder]");
const root = find("[data-root]");
const file = find("[data-file]");
const fileName = find("[data-filename]");
const preview = find("[data-preview]");
const source = find("[data-source]");
const thread = find("[data-conversation]");
const form = find("[data-task]");
const input = form.querySelector("textarea");
const send = form.querySelector("button");
const model = find("[data-model]");
const status = find("[data-status]");
const error = find("[data-error]");
const notice = find("[data-notice]");
const changes = find("[data-changes]");
const diff = find("[data-diff]");
const diffName = find("[data-change-file]");
const apply = find("[data-apply]");
const discard = find("[data-discard]");

let state = {};
let enabled = false;
let busy = false;

function feedback(message = "") {
  error.textContent = message;
  error.hidden = !message;
}

function controls() {
  const locked = !enabled || busy;
  folder.disabled = locked;
  file.disabled = locked || !state.root;
  input.disabled = locked || !state.root;
  input.placeholder = state.file ? "Ask Kaia to edit this file" : "Describe the edit and quote the text to change";
  model.disabled = locked;
  send.disabled = locked || !state.root || !input.value.trim() || !model.value;
  apply.disabled = locked || !state.draft;
  discard.disabled = locked || !state.draft;
}

function render(next) {
  state = next;
  root.hidden = !state.root;
  root.textContent = state.root ?? "";
  folder.textContent = state.root ? "Change folder" : "Choose folder";
  fileName.textContent = state.file?.name ?? "";
  preview.hidden = !state.file;
  source.textContent = state.file?.text ?? "";
  notice.hidden = !state.root;
  changes.hidden = !state.draft;
  diffName.textContent = state.draft?.name ?? "";
  diff.replaceChildren();
  const marker = { add: "+", remove: "−", context: " " };
  for (const { kind, text } of state.draft?.lines ?? []) {
    const line = document.createElement("span");
    line.className = "home-diff-line";
    line.dataset.kind = kind;
    line.textContent = `${marker[kind]} ${text}`;
    diff.append(line);
  }
  controls();
}

function addMessage(content) {
  const message = document.createElement("p");
  message.className = "home-message";
  message.dataset.role = "user";
  message.textContent = content;
  thread.append(message);
}

async function action(run, progress, success) {
  if (busy) return;
  busy = true;
  controls();
  feedback();
  status.textContent = progress;
  try {
    const result = await run();
    if (result.error) throw Error(result.error);
    if (result.data) render(result.data);
    status.textContent = result.data ? success : "";
  } catch (failure) {
    status.textContent = "";
    feedback(failure.message);
  } finally {
    busy = false;
    controls();
  }
}

folder.addEventListener("click", () => action(api.chooseFolder, "", ""));
file.addEventListener("click", () => action(api.chooseFile, "", ""));
input.addEventListener("input", controls);
model.addEventListener("change", controls);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!send.disabled) form.requestSubmit();
  }
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (send.disabled) return;
  const request = input.value.trim();
  input.value = "";
  addMessage(request);
  return action(() => api.propose(model.value, request), "Kaia is preparing a change…", "Review the proposed changes.");
});
apply.addEventListener("click", () => action(() => api.apply(state.draft.id), "Applying change…", "Change applied."));
discard.addEventListener("click", () => action(api.discard, "", "Change discarded."));

async function loadWorkspace() {
  const current = await api.state();
  if (current.error) throw Error(current.error);
  busy = current.data.working;
  status.textContent = busy ? "Kaia is working on a file…" : "";
  render(current.data);
  if (busy) setTimeout(() => loadWorkspace().catch((failure) => feedback(failure.message)), 800);
}

try {
  const response = await fetch("/api/session");
  const account = await response.json();
  if (!account.signedIn || account.mustChangePassword) throw Error("Sign in from Chat to use Workspace.");
  for (const { id, label } of account.models) model.add(new Option(label, id));
  enabled = true;
  await loadWorkspace();
} catch (failure) {
  feedback(failure.message);
}
