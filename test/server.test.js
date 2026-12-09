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
  const server = createServer({ passwordHash, bridgeToken, secure: false, ...options });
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
