import assert from "node:assert/strict";
import { once } from "node:events";
import { scryptSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer } from "../server.js";

const accessKey = "test-password";
const salt = Buffer.alloc(16, 3);
const passwordHash = `${salt.toString("hex")}:${scryptSync(accessKey, salt, 64).toString("hex")}`;
const bridgeToken = "x".repeat(43);
const bridgeHeaders = { authorization: `Bearer ${bridgeToken}` };
const model = "qwen3.8:27b";
const worker = "test_bridge_123456789";
const prompt = { model, messages: [{ role: "user", content: "Kia ora" }] };

async function start(t, options) {
  const server = createServer({ passwordHash, bridgeToken, secure: false, projectsFile: null, ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return async (path, data, extraHeaders = {}) => {
    const response = await fetch(`${origin}${path}`, data === undefined
      ? { headers: extraHeaders }
      : { method: "POST", headers: { "content-type": "application/json", ...extraHeaders }, body: JSON.stringify(data) });
    const isJson = response.headers.get("content-type")?.startsWith("application/json");
    return { status: response.status, data: await (isJson ? response.json() : response.text()), headers: response.headers };
  };
}

async function logIn(request) {
  const res = await request("/api/login", { password: accessKey });
  assert.equal(res.status, 200);
  const token = res.headers.get("set-cookie");
  assert.match(token, /HttpOnly; SameSite=Strict/);
  return { cookie: token.split(";")[0] };
}

test("web search is scoped to a chat job and persists only citations from the search provider", async (t) => {
  const calls = [];
  const source = { title: "Public report", url: "https://example.org/report", content: "A public fact." };
  const request = await start(t, {
    tavilySearchKey: "fixture-key",
    searchFetch: async (url, options) => {
      calls.push({ url, options });
      const { query } = JSON.parse(options.body);
      if (query === "unavailable") return new Response(null, { status: 429 });
      if (query === "empty") return Response.json({ results: [] });
      if (query === "malformed") return Response.json({ unexpected: [] });
      return Response.json({ results: [
        { title: "Invalid", url: "javascript:alert(1)", content: "Unsafe source." },
        { title: "Credentials", url: "https://private:credentials@example.org/", content: "Unsafe source." },
        source,
        source,
      ] });
    },
  });
  const auth = await logIn(request);
  const api = (path, body) => request(path, body, auth);
  const liveBridge = (route, payload) => request(`/bridge/${route}`, { worker, ...payload }, bridgeHeaders);
  const queue = (content, webSearch = false) => api("/api/chat", {
    model, conversationId: null, webSearch, messages: [{ role: "user", content }],
  });
  const getReply = (id) => api(`/api/chat/${id}`);
  const { data: signedOut } = await request("/api/session");
  assert.equal(signedOut.webSearch, undefined);
  await liveBridge("poll");
  assert.equal((await api("/api/session")).data.webSearch, false);
  assert.equal((await queue("Find a public report.", true)).status, 503);
  await liveBridge("poll", { webSearch: true });
  assert.equal((await api("/api/status")).data.webSearch, true);

  const current = await queue("What were the latest findings?");
  assert.equal(current.status, 202);
  const id = current.data.id;
  assert.equal((await liveBridge("search", { id, query: "latest report" })).status, 404);
  assert.equal((await liveBridge("poll")).data.job, null);
  assert.equal((await liveBridge("poll", { webSearch: true })).data.job.search, "auto");
  assert.equal((await request("/bridge/search", { worker, id, query: "latest report" })).status, 401);
  assert.equal((await liveBridge("search", { id, worker: "another_worker_1234", query: "latest report" })).status, 404);
  assert.equal((await liveBridge("search", { id, query: "" })).status, 400);
  const retrieved = (await liveBridge("search", { id, query: " latest    report " })).data;
  assert.equal(retrieved.status, "complete");
  assert.deepEqual(retrieved.sources, [{ id: 1, title: source.title, url: source.url, text: source.content }]);
  assert.deepEqual((await liveBridge("search", { id, query: "latest report" })).data, retrieved);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.href, "https://api.tavily.com/search");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.Authorization, "Bearer fixture-key");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    query: "latest report", search_depth: "basic", max_results: 6, auto_parameters: false,
    include_answer: false, include_raw_content: false,
  });
  assert.equal((await getReply(id)).data.searching, true);
  await liveBridge("result", { id, reply: "The public report said this [1]." });
  const references = { status: "complete", sources: [{ id: 1, title: source.title, url: source.url }] };
  assert.deepEqual((await getReply(id)).data.search, references);
  assert.deepEqual((await api(`/api/conversations/${current.data.conversationId}`)).data.messages[1].search, references);
  assert.equal((await liveBridge("search", { id, query: "later" })).status, 404);

  const timeless = (await queue("What is 3 plus 4?")).data;
  assert.equal((await liveBridge("poll", { webSearch: true })).data.job.search, "auto");
  await liveBridge("result", { id: timeless.id, reply: "Seven." });
  assert.equal((await getReply(timeless.id)).data.search, undefined);
  assert.equal(calls.length, 1);

  const explicit = (await queue("Find a public report.", true)).data;
  assert.equal((await liveBridge("poll", { webSearch: true })).data.job.search, "manual");
  assert.deepEqual((await liveBridge("search", { id: explicit.id, query: "unavailable" })).data, {
    status: "unavailable", sources: [],
  });
  await liveBridge("result", { id: explicit.id, reply: "I could not verify this on the web." });
  assert.deepEqual((await getReply(explicit.id)).data.search, { status: "unavailable", sources: [] });

  const projectLookup = await api("/api/chat", {
    model, webSearch: true, messages: [{ role: "user", content: "Find the release notes." }],
  });
  assert.equal(projectLookup.status, 202);
  assert.equal(projectLookup.data.conversationId, undefined);
  assert.equal((await liveBridge("poll", { webSearch: true })).data.job.search, "manual");
  await liveBridge("search", { id: projectLookup.data.id, query: "latest report" });
  await liveBridge("result", { id: projectLookup.data.id, reply: "Release notes [1]." });
  assert.deepEqual((await getReply(projectLookup.data.id)).data.search, references);

  for (const [query, status] of [["empty", "empty"], ["malformed", "unavailable"]]) {
    const next = (await queue("Search the web again.", true)).data;
    await liveBridge("poll", { webSearch: true });
    assert.deepEqual((await liveBridge("search", { id: next.id, query })).data, { status, sources: [] });
    await liveBridge("result", { id: next.id, reply: "No source was available." });
  }

  const capability = await queue("Can you do internet searches now?");
  assert.equal((await getReply(capability.data.id)).data.state, "complete");
  assert.match((await getReply(capability.data.id)).data.reply, /Web search is available/);
  assert.equal((await liveBridge("poll", { webSearch: true })).data.job, null);

  const direct = await queue("Search the web for RFC 9110 and cite the sources.");
  assert.equal(direct.status, 202);
  const assignment = (await liveBridge("poll", { webSearch: true })).data.job;
  assert.equal(assignment.search, undefined);
  assert.equal(assignment.messages[0].role, "system");
  assert.match(assignment.messages[0].content, /A public fact/);
  assert.equal(JSON.parse(calls.at(-1).options.body).query, "RFC 9110");
  await liveBridge("result", { id: direct.data.id, reply: "Here is the public fact." });
  const completed = (await getReply(direct.data.id)).data;
  assert.deepEqual(completed.search, references);
  assert.match(completed.reply, /Sources: \[1\]/);

  const priorCount = calls.length;
  await queue("Search the web for my private project at C:\\Users\\Mika\\notes.txt.");
  assert.equal((await liveBridge("poll", { webSearch: true })).data.job.search, "auto");
  assert.equal(calls.length, priorCount);
});

test("chat search, archive, restore and delete stay consistent on disk and across sessions", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "kaia-history-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const projectsFile = join(folder, "projects.json");
  const request = await start(t, { projectsFile });
  const auth = await logIn(request);
  const api = (path, body) => request(path, body, auth);
  const bridge = (path, body) => request(`/bridge/${path}`, { worker, ...body }, bridgeHeaders);
  const history = () => api("/api/projects").then(({ data }) => data.conversations);
  const find = (query) => api("/api/conversations/search", { query }).then(({ data }) => data.conversations);
  const archived = () => api("/api/conversations/archived").then(({ data }) => data.conversations);
  assert.equal((await request("/api/conversations/search", { query: "archive" })).status, 401);
  assert.equal((await request("/api/conversations/archived")).status, 401);
  assert.equal((await api("/api/conversations/search", { query: 42 })).status, 400);

  const project = (await api("/api/projects", { name: "Example project", memory: "project-only" })).data;
  await bridge("poll");
  async function queue(content, conversationId = null, projectId = project.id) {
    const response = await api("/api/chat", { model, conversationId, projectId, messages: [{ role: "user", content }] });
    assert.equal(response.status, 202, response.data.error);
    assert.equal((await bridge("poll")).data.job.id, response.data.id);
    return response.data;
  }
  const first = await queue("Rimu garden");
  const id = first.conversationId;
  const url = `/api/conversations/${id}`;
  assert.equal((await bridge("result", { id: first.id, reply: "The workshop is on Rātū." })).status, 200);
  const latest = await queue("Other chat", null, null);
  assert.equal((await bridge("result", { id: latest.id, reply: "Other answer." })).status, 200);
  assert.deepEqual((await history()).map((chat) => chat.id), [latest.conversationId, id]);
  assert.deepEqual((await find("RIMU GARDEN")).map((chat) => chat.id), [id]);
  assert.deepEqual((await find("on Ra\u0304tu\u0304")).map((chat) => chat.id), [id]);
  assert.deepEqual(await find("nothing matches"), []);

  const followUp = await queue("Can you remind me?", id);
  assert.equal((await api(`${url}/archive`, {})).status, 409);
  assert.equal((await api(`${url}/delete`, {})).status, 409);
  assert.equal((await bridge("result", { id: followUp.id, reply: "Rātū at three." })).status, 200);
  assert.equal((await api(`${url}/archive`, {})).status, 200);
  assert.deepEqual((await history()).map((chat) => chat.id), [latest.conversationId]);
  assert.deepEqual((await archived()).map((chat) => chat.id), [id]);
  assert.equal((await find("at three"))[0].archived, true);
  assert.equal((await api(url)).data.messages.length, 4);
  const archivedFollowUp = await queue("Which room?", id);
  assert.equal((await bridge("result", { id: archivedFollowUp.id, reply: "Room four." })).status, 200);
  assert.equal((await api(`/api/chat/${archivedFollowUp.id}`)).data.archived, true);
  assert.equal((await find("Room four"))[0].archived, true);
  assert.deepEqual((await history()).map((chat) => chat.id), [latest.conversationId]);

  assert.equal((await api(`${url}/unarchive`, {})).status, 200);
  assert.deepEqual((await history()).map((chat) => [chat.id, chat.projectId]), [
    [id, project.id], [latest.conversationId, null],
  ]);
  assert.deepEqual(await archived(), []);
  assert.equal((await find("Rimu"))[0].archived, false);
  assert.equal((await api(`${url}/archive`, {})).status, 200);
  assert.equal((await api(`${url}/delete`, {})).status, 200);
  assert.equal((await api(url)).status, 404);
  assert.equal((await api(`${url}/unarchive`, {})).status, 404);
  assert.equal((await api(`/api/chat/${first.id}`)).status, 404);
  assert.equal((await api(`/api/chat/${followUp.id}`)).status, 404);
  assert.equal((await api(`/api/chat/${archivedFollowUp.id}`)).status, 404);
  assert.deepEqual(await find("Rimu"), []);
  assert.deepEqual(await find("Rātū"), []);
  assert.deepEqual(await archived(), []);

  const restarted = await start(t, { projectsFile });
  const secondAuth = await logIn(restarted);
  assert.equal((await restarted(url, undefined, secondAuth)).status, 404);
  assert.equal((await restarted("/api/projects", undefined, secondAuth)).data.conversations.length, 1);
  assert.deepEqual((await restarted("/api/conversations/search", { query: "Rātū" }, secondAuth)).data.conversations, []);
});

test("chat attachments validate, reach the model, survive reopening, and stay in their chat", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "kaia-attachments-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const projectsFile = join(folder, "projects.json");
  const request = await start(t, { projectsFile });
  const auth = await logIn(request);
  const api = (path, body) => request(path, body, auth);
  const poll = (imageModels) => request("/bridge/poll", { worker, imageModels }, bridgeHeaders);
  const ask = (content, attachments, conversationId = null) => api("/api/chat", {
    model, conversationId, messages: [{ role: "user", content }], attachments,
  });
  const upload = (name, contents) => ({ name, data: Buffer.from(contents).toString("base64") });
  const notes = upload("notes.md", "The file-only marker is pāua-clock.");
  const image = {
    name: "photo.png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  };
  assert.equal((await request("/api/chat", { ...prompt, attachments: [notes] })).status, 401);
  await poll();
  assert.deepEqual((await api("/api/session")).data.imageModels, []);
  assert.equal((await ask("Read the image", [image])).status, 400);
  assert.equal((await ask("Read the file", [upload("report.pdf", "pdf")])).status, 415);
  assert.equal((await ask("Read the file", [upload("huge.txt", "X".repeat(20_481))])).status, 413);
  assert.equal((await ask("Read the file", [upload("bad.txt", [0xff, 0x00])])).status, 400);
  assert.equal((await ask("Read the file", Array(5).fill(notes))).status, 400);

  await poll([model, "unapproved"]);
  assert.deepEqual((await api("/api/status")).data.imageModels, [model]);
  assert.equal((await ask("Read the image", [upload("bad.png", "not an image")])).status, 400);
  assert.equal((await ask("Read the images", [image, image, image])).status, 400);

  const queued = await ask("What do these attachments contain?", [notes, image]);
  assert.equal(queued.status, 202, queued.data.error);
  const conversationId = queued.data.conversationId;
  const url = `/api/conversations/${conversationId}`;
  assert.deepEqual(queued.data.attachments.map(({ name, kind }) => [name, kind]), [
    ["notes.md", "text"], ["photo.png", "image"],
  ]);
  const otherWorker = await request("/bridge/poll", { worker: "another_worker_1234" }, bridgeHeaders);
  assert.equal(otherWorker.data.job, null);
  const { job } = (await poll([model])).data;
  assert.equal(job.id, queued.data.id);
  assert.match(job.messages[0].content, /pāua-clock/);
  assert.match(job.messages[0].content, /photo\.png/);
  assert.deepEqual(job.messages.at(-1).images, [image.data]);
  assert.equal((await request("/bridge/result", { worker, id: job.id, reply: "I read both attachments." }, bridgeHeaders)).status, 200);
  const persisted = (await api(url)).data;
  assert.deepEqual(persisted.messages[0].attachments, queued.data.attachments);
  assert.doesNotMatch(JSON.stringify(persisted), /pāua-clock|iVBOR/);
  assert.doesNotMatch(readFileSync(projectsFile, "utf8"), /pāua-clock|iVBOR/);
  const textPath = join(`${projectsFile}.attachments`, persisted.messages[0].attachments[0].id);
  assert.match(readFileSync(textPath, "utf8"), /pāua-clock/);

  const restarted = await start(t, { projectsFile });
  const newAuth = await logIn(restarted);
  const pollAgain = () => restarted("/bridge/poll", { worker, imageModels: [model] }, bridgeHeaders);
  const follow = (conversationId) => restarted("/api/chat", {
    model, conversationId, messages: [{ role: "user", content: "Can you remind me what they show?" }],
  }, newAuth);
  await pollAgain();
  const continued = await follow(conversationId);
  assert.equal(continued.status, 202);
  const next = (await pollAgain()).data.job;
  assert.match(next.messages[0].content, /pāua-clock/);
  assert.deepEqual(next.messages.at(-1).images, [image.data]);
  assert.equal((await restarted("/bridge/result", { worker, id: next.id, reply: "Here is what I found." }, bridgeHeaders)).status, 200);
  const unrelated = await follow(null);
  assert.equal(unrelated.status, 202);
  const newJob = (await pollAgain()).data.job;
  assert.equal(newJob.messages.at(-1).images, undefined);
  assert.doesNotMatch(JSON.stringify(newJob), /pāua-clock|iVBOR/);
  assert.equal((await restarted(`${url}/delete`, {}, newAuth)).status, 200);
  assert.throws(() => readFileSync(textPath), { code: "ENOENT" });
});

test("projects persist sources and chats and enforce memory in both directions", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "kaia-projects-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const projectsFile = join(folder, "projects.json");
  const request = await start(t, { projectsFile });
  assert.equal((await request("/api/projects")).status, 401);
  assert.equal((await request("/api/projects", { name: "Unauthorized", memory: "default" })).status, 401);
  const auth = await logIn(request);
  const api = (path, body) => request(path, body, auth);
  const bridge = (path, body) => request(`/bridge/${path}`, { worker, ...body }, bridgeHeaders);
  assert.equal((await api("/api/session")).data.projects, true);
  assert.equal((await api("/api/projects", { name: "Work", memory: "unknown" })).status, 400);
  const isolated = (await api("/api/projects", { name: "Private Project", memory: "project-only" })).data;
  const shared = (await api("/api/projects", { name: "Default Project", memory: "default" })).data;
  const settingsPath = `/api/projects/${isolated.id}/settings`;
  const sourcesPath = `/api/projects/${isolated.id}/sources`;
  const setMemory = (memory) => api(settingsPath, { name: isolated.name, memory, instructions: "Use short sentences." });
  assert.equal((await setMemory("project-only")).status, 200);

  const file = { name: "notes.md", content: "The source token is cedar-file-token." };
  assert.equal((await api(sourcesPath, { files: [file, { name: "diagram.png", content: "test" }] })).status, 415);
  assert.equal((await api(sourcesPath, { files: [{ name: "oversize.txt", content: "x".repeat(20_481) }] })).status, 413);
  assert.deepEqual((await api("/api/projects")).data.projects.find(({ id }) => id === isolated.id).sources, []);
  const added = await api(sourcesPath, { files: [file] });
  assert.deepEqual(added.data.sources.map(({ name }) => name), ["notes.md"]);
  const sourceId = added.data.sources[0].id;
  assert.equal((await api(sourcesPath, { files: Array(5).fill(file) })).status, 400);

  await bridge("poll");
  async function answer(projectId, content, inspect, conversationId = null) {
    const queued = await api("/api/chat", { model, messages: [{ role: "user", content }], projectId, conversationId });
    assert.equal(queued.status, 202, queued.data.error);
    const assignment = await bridge("poll");
    assert.equal(assignment.data.job.id, queued.data.id);
    assert.equal(assignment.data.job.messages.at(-1).content, content);
    inspect?.(assignment.data.job.messages.map((item) => item.content).join("\n"));
    const result = { id: queued.data.id, reply: "A test reply." };
    assert.equal((await bridge("result", result)).status, 200);
    assert.equal((await bridge("result", result)).status, 200);
    return queued.data.conversationId;
  }

  await answer(null, "Remember general-sandalwood-token.");
  const privateChat = await answer(isolated.id, "Remember private-rimu-token.", (context) => {
    assert.match(context, /Use short sentences.*[\s\S]*cedar-file-token/);
    assert.doesNotMatch(context, /general-sandalwood-token/);
  });
  await answer(shared.id, "Remember default-matai-token.", (context) => {
    assert.match(context, /general-sandalwood-token/);
    assert.doesNotMatch(context, /private-rimu-token|cedar-file-token|Use short sentences/);
  });
  await answer(isolated.id, "What did I say in this project?", (context) => {
    assert.match(context, /private-rimu-token/);
    assert.doesNotMatch(context, /general-sandalwood-token|default-matai-token/);
  });
  await answer(null, "What did I say about default-matai-token?", (context) => {
    assert.match(context, /"projectChats":\[\],"otherChats":\[[^\n]*default-matai-token/);
    assert.doesNotMatch(context, /private-rimu-token|cedar-file-token/);
  });

  assert.equal((await api("/api/chat", {
    model, messages: prompt.messages, projectId: shared.id, conversationId: privateChat,
  })).status, 400);
  assert.equal((await setMemory("default")).status, 200);
  await answer(shared.id, "Find the rimu note.", (context) => {
    assert.match(context, /private-rimu-token/);
    assert.doesNotMatch(context, /cedar-file-token|Use short sentences/);
  });
  await answer(isolated.id, "Which details can I reference?", (context) => {
    assert.match(context, /default-matai-token/);
  }, privateChat);
  assert.equal((await setMemory("project-only")).status, 200);
  await answer(null, "Find the rimu note from earlier.", (context) => {
    assert.doesNotMatch(context, /private-rimu-token/);
  });

  const restarted = await start(t, { projectsFile });
  const newAuth = await logIn(restarted);
  const index = (await restarted("/api/projects", undefined, newAuth)).data;
  const reopened = index.projects.find(({ id }) => id === isolated.id);
  assert.equal(reopened.memory, "project-only");
  assert.equal(reopened.instructions, "Use short sentences.");
  assert.deepEqual(reopened.sources, [{ id: sourceId, name: file.name }]);
  const conversation = (await restarted(`/api/conversations/${privateChat}`, undefined, newAuth)).data;
  assert.equal(conversation.projectId, isolated.id);
  assert.equal(conversation.messages.length, 4);
  assert.equal(conversation.messages.at(-1).content, "A test reply.");
  assert.equal((await restarted(`${sourcesPath}/${sourceId}/remove`, {}, newAuth)).status, 200);
  assert.deepEqual((await restarted("/api/projects", undefined, newAuth)).data.projects.find(({ id }) => id === isolated.id).sources, []);
});

test("the app displays the next release version on each new commit and keeps it on restart or rollback", async (t) => {
  const deploymentVolume = mkdtempSync(join(tmpdir(), "kaia-versions-"));
  t.after(() => rmSync(deploymentVolume, { recursive: true, force: true }));
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const [major, minor, patch] = version.split(".").map(Number);
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  const third = "c".repeat(40);

  async function expectVersion(deploymentCommit, number) {
    const request = await start(t, { deploymentCommit, deploymentVolume });
    const response = await request("/");
    assert.equal(response.status, 200);
    const labels = Array.from(response.data.matchAll(/class="home-version"[^>]*>([^<]+)</g), (match) => match[1]);
    assert.deepEqual(labels, Array(3).fill(`v${major}.${minor}.${number}`));
  }

  await expectVersion(first, patch + 1);
  await expectVersion(first, patch + 1);
  await expectVersion(second, patch + 2);
  await expectVersion(first, patch + 1);
  await expectVersion(third, patch + 3);
});

test("credentials, model validation, and origin checks protect the home PC", async (t) => {
  assert.throws(() => createServer({ passwordHash }), /BRIDGE_TOKEN/);
  const request = await start(t);
  assert.equal((await request("/api/chat", prompt)).status, 401);
  assert.equal((await request("/bridge/poll", { worker })).status, 401);
  assert.equal((await request("/api/login", { password: "wrong" })).status, 401);
  assert.equal((await request("/api/login", { password: accessKey }, { origin: "https://other.example" })).status, 403);
  const auth = await logIn(request);
  assert.equal((await request("/api/chat", { ...prompt, model: "anything:cloud" }, auth)).status, 400);
  assert.equal((await request("/api/chat", prompt, auth)).status, 503);
  await request("/api/logout", {}, auth);
  assert.equal((await request("/api/status", undefined, auth)).status, 401);
});

test("email sign-in requires replacing the temporary password and persists later changes", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "kaia-account-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const accountFile = join(folder, "account.json");
  const email = "owner@example.com";
  const options = { accountEmail: email, accountFile, initialHash: passwordHash };
  const request = await start(t, options);
  const signIn = (password, enteredEmail = "OWNER@example.com") => request("/api/login", { email: enteredEmail, password });
  const auth = (response) => ({ cookie: response.headers.get("set-cookie").split(";")[0] });
  const change = (currentPassword, newPassword, session) => request("/api/account/password", { currentPassword, newPassword }, session);
  const firstPassword = "sample7";
  const nextPassword = "sample8";

  assert.deepEqual((await request("/api/session")).data, { signedIn: false, emailLogin: true });
  assert.equal((await signIn(accessKey, "wrong@example.com")).status, 401);
  assert.equal((await request("/api/login", { password: accessKey })).status, 400);
  assert.equal((await change(accessKey, firstPassword)).status, 401);
  const first = auth(await signIn(accessKey));
  const second = auth(await signIn(accessKey));
  assert.equal((await request("/api/session", undefined, first)).data.mustChangePassword, true);
  assert.equal((await request("/api/build", undefined, first)).status, 403);
  assert.equal((await request("/api/chat", prompt, first)).status, 403);
  assert.equal((await change("wrong", firstPassword, first)).status, 400);
  assert.equal((await change(accessKey, "short6", first)).status, 400);
  const updated = auth(await change(accessKey, firstPassword, first));
  assert.equal((await request("/api/session", undefined, updated)).data.mustChangePassword, false);
  assert.equal((await request("/api/session", undefined, first)).data.signedIn, false);
  assert.equal((await request("/api/session", undefined, second)).data.signedIn, false);
  assert.equal((await signIn(accessKey)).status, 401);

  const changed = await change(firstPassword, nextPassword, updated);
  assert.equal(changed.status, 200);
  assert.equal(readFileSync(accountFile, "utf8").includes(nextPassword), false);
  const restarted = await start(t, { ...options, initialHash: undefined });
  assert.equal((await restarted("/api/login", { email, password: firstPassword })).status, 401);
  assert.equal((await restarted("/api/login", { email, password: nextPassword })).status, 200);
});

test("desktop sign-in survives a server restart and sign-out revokes the saved token", async (t) => {
  const deploymentVolume = mkdtempSync(join(tmpdir(), "kaia-sessions-"));
  t.after(() => rmSync(deploymentVolume, { recursive: true, force: true }));
  const options = { deploymentVolume };
  const request = await start(t, options);
  const browser = await logIn(request);
  const login = await request("/api/login", { password: accessKey, remember: true });
  assert.equal(login.status, 200);
  const header = login.headers.get("set-cookie");
  assert.match(header, /Max-Age=2592000/);
  const desktop = { cookie: header.split(";")[0] };
  assert.equal(readFileSync(join(deploymentVolume, "sessions.json"), "utf8").includes(desktop.cookie.split("=")[1]), false);
  const restarted = await start(t, options);
  assert.equal((await restarted("/api/session", undefined, browser)).data.signedIn, false);
  assert.equal((await restarted("/api/session", undefined, desktop)).data.signedIn, true);
  assert.equal((await restarted("/api/logout", {}, desktop)).status, 200);
  const afterLogout = await start(t, options);
  assert.equal((await afterLogout("/api/session", undefined, desktop)).data.signedIn, false);
});

test("the authorized bridge claims one chat and returns a reply only to its session", async (t) => {
  const request = await start(t);
  const auth = await logIn(request);
  const otherSession = await logIn(request);
  assert.deepEqual((await request("/bridge/poll", { worker }, bridgeHeaders)).data, { job: null });
  assert.equal((await request("/api/status", undefined, auth)).data.online, true);

  const job = await request("/api/chat", prompt, auth);
  assert.equal(job.status, 202);
  const { id } = job.data;
  assert.equal((await request("/api/chat", prompt, auth)).status, 409);
  assert.deepEqual((await request("/bridge/poll", { worker }, bridgeHeaders)).data.job, { id, ...prompt });
  assert.deepEqual((await request("/bridge/poll", { worker: "other_bridge_123456789" }, bridgeHeaders)).data, { job: null });
  assert.equal((await request(`/api/chat/${id}`, undefined, otherSession)).status, 404);

  const snapshot = { id, worker, sequence: 2, text: "Kia ora" };
  assert.equal((await request("/bridge/partial", snapshot, bridgeHeaders)).status, 200);
  assert.equal((await request("/bridge/partial", { ...snapshot, sequence: 1, text: "Kia" }, bridgeHeaders)).status, 200);
  assert.equal((await request("/bridge/partial", { ...snapshot, worker: "other_bridge_123456789" }, bridgeHeaders)).status, 404);
  assert.deepEqual((await request(`/api/chat/${id}`, undefined, auth)).data, { state: "running", partial: "Kia ora" });

  const result = { id, worker, reply: "Kia ora!" };
  assert.equal((await request("/bridge/result", result, bridgeHeaders)).status, 200);
  assert.equal((await request("/bridge/result", result, bridgeHeaders)).status, 200);
  assert.deepEqual((await request(`/api/chat/${id}`, undefined, auth)).data, { state: "complete", reply: "Kia ora!" });
});

test("the existing bridge can finish a reply without snapshots", async (t) => {
  const request = await start(t);
  const auth = await logIn(request);
  await request("/bridge/poll", { worker }, bridgeHeaders);
  const { data: { id } } = await request("/api/chat", prompt, auth);
  await request("/bridge/poll", { worker }, bridgeHeaders);
  await request("/bridge/result", { id, worker, reply: "Hello from the existing bridge." }, bridgeHeaders);
  assert.deepEqual((await request(`/api/chat/${id}`, undefined, auth)).data, {
    state: "complete", reply: "Hello from the existing bridge.",
  });
});
