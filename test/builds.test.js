import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createBuilds } from "../builds.js";

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

test("a worktree proposal survives restart, requires passing checks and rejects paths outside the repository", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "kaia-build-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.ok(url.endsWith("/commits/main"));
    return Response.json({ sha: "test-commit", commit: { tree: { sha: "test-tree" } } });
  });
  const token = "x".repeat(43);
  const options = { token, file: join(folder, "state.json"), RequestError };
  const first = createBuilds(options);
  const { id } = await first.user("POST", "/api/build", { task: "Update the send button" });
  const read = (data) => async () => data;
  const auth = { method: "POST", headers: { authorization: `Bearer ${token}` } };
  const worker = "f".repeat(32);
  const resumed = createBuilds(options);
  await assert.rejects(resumed.worker({ ...auth, headers: {} }, "/build-worker/poll", read({ worker })));
  assert.deepEqual(await resumed.worker(auth, "/build-worker/poll", read({ worker })), { job: null });
  const claimed = await resumed.worker(auth, "/build-worker/poll", read({ worker, protocol: 2 }));
  assert.equal(claimed.job.id, id);
  assert.equal(claimed.job.base, "test-commit");
  assert.equal(claimed.job.tree, "test-tree");
  const changes = [{ path: "test/new.test.js", content: "// New test\n", mode: "100644" }];
  await assert.rejects(resumed.worker(auth, "/build-worker/result", read({
    id, worker, changes,
  })), /after the local checks pass/);
  await resumed.worker(auth, "/build-worker/progress", read({
    id, worker, stage: "testing", check: { attempt: 2, status: "passed", output: "All tests passed." },
  }));
  await assert.rejects(resumed.worker(auth, "/build-worker/result", read({
    id, worker, changes: [{ path: "../server.js", content: "blocked", mode: "100644" }],
  })), /valid patch/);
  await resumed.worker(auth, "/build-worker/result", read({ id, worker, changes }));
  const ready = await createBuilds(options).user("GET", "/api/build");
  assert.equal(ready.job.state, "review");
  assert.deepEqual(ready.job.changes, changes);
  assert.equal(ready.job.check.status, "passed");
  await resumed.user("POST", "/api/build/discard", { id });
  assert.equal((await resumed.user("GET", "/api/build")).job.state, "discarded");
});

test("steering invalidates stale checks and reopens a saved draft on the same base", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "kaia-steer-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async () => Response.json({ sha: "base", commit: { tree: { sha: "tree" } } }));
  const token = "x".repeat(43);
  const options = { token, file: join(folder, "state.json"), RequestError, githubApp: {} };
  let build = createBuilds(options);
  const { id } = await build.user("POST", "/api/build", { task: "Clarify a label" });
  const worker = "f".repeat(32);
  const auth = { method: "POST", headers: { authorization: `Bearer ${token}` } };
  const call = (path, body = {}) => build.worker(auth, `/build-worker/${path}`,
    async () => ({ id, worker, protocol: 2, steering: true, ...body }));
  const state = async () => (await build.user("GET", "/api/build")).job;
  const changes = [{ path: "public/index.html", content: "<button>Changes</button>\n", mode: "100644" }];
  const diffs = [{ path: "public/index.html", patch: "@@ -1 +1 @@\n-Old\n+Changes\n", truncated: false }];
  const check = { attempt: 1, status: "passed", output: "All tests passed." };

  await call("poll");
  await call("progress", { stage: "testing", check, revision: 0 });
  const message = { id, messageId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", text: "Use Changes as the label" };
  await build.user("POST", "/api/build/steer", message);
  await build.user("POST", "/api/build/steer", message);
  const progress = await call("progress", { stage: "testing", check, revision: 0 });
  assert.deepEqual(progress.followups, [{ id: message.messageId, text: message.text }]);
  assert.equal((await state()).check, undefined);
  await call("result", { changes, diffs, revision: 0 });
  assert.equal((await state()).state, "queued");
  assert.equal((await state()).draft, undefined);

  build = createBuilds(options);
  assert.deepEqual(await call("poll", { steering: false }), { job: null });
  const { job } = await call("poll");
  assert.equal(job.base, "base");
  assert.deepEqual(job.draft, changes);
  assert.equal(job.followups.length, 1);
  await call("progress", { stage: "testing", check: { ...check, status: "failed" }, revision: 1 });
  await call("progress", { stage: "testing", check: { ...check, attempt: 2 }, revision: 1 });
  await assert.rejects(call("result", { changes, diffs: [], revision: 1 }), /diff for each changed file/);
  await call("result", { changes, diffs, revision: 1 });
  assert.equal((await state()).state, "review");
  assert.deepEqual((await state()).diffs, diffs);
  assert.deepEqual((await state()).checks.map(({ status }) => status), ["failed", "passed"]);
  await assert.rejects(build.user("POST", "/api/build/publish", { id, revision: 0 }), /patch changed/);

  await build.user("POST", "/api/build/steer", {
    id, messageId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", text: "Use Review changes instead",
  });
  assert.equal((await state()).state, "queued");
  assert.equal((await state()).diffs, undefined);
  const revision = (await call("poll")).job;
  assert.deepEqual(revision.draft, changes);
  assert.equal(revision.followups.length, 2);
});

test("deployment requires successful CI and merges only the reviewed GitHub commit", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "kaia-deploy-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const token = "x".repeat(43);
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const build = createBuilds({
    token, file: join(folder, "state.json"), RequestError,
    githubApp: { appId: "123", installationId: "456", privateKey },
  });
  const approvedHead = "a".repeat(40);
  let head = approvedHead;
  let ciPassed = false;
  let merged = 0;
  const pullRequest = () => ({
    number: 24, head: { sha: head }, base: { ref: "main" }, state: "open",
    html_url: "https://github.com/MilakTheEngineer/Kaia/pull/24",
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const respond = (data) => Response.json(data);
    if (pathname.endsWith("/commits/main")) return respond({ sha: "base", commit: { tree: { sha: "tree" } } });
    if (pathname.endsWith("/access_tokens")) return respond({ token: "installation" });
    if (pathname.includes("/git/ref/heads/")) return new Response(null, { status: 404 });
    if (pathname.endsWith("/git/trees")) return respond({ sha: "proposed-tree" });
    if (pathname.endsWith("/git/commits")) return respond({ sha: approvedHead });
    if (pathname.endsWith("/git/refs")) return respond({ ref: "refs/heads/kaia/test" });
    if (pathname.endsWith("/pulls") && options.method === "GET") return respond([]);
    if (pathname.endsWith("/pulls")) return respond(pullRequest());
    if (pathname.endsWith("/pulls/24")) return respond(pullRequest());
    if (pathname.endsWith("/actions/workflows/ci.yml/runs")) {
      assert.equal(searchParams.get("head_sha"), approvedHead);
      return respond({ workflow_runs: ciPassed ? [{ status: "completed", conclusion: "success" }] : [] });
    }
    assert.equal(pathname, "/repos/MilakTheEngineer/Kaia/pulls/24/merge");
    assert.equal(JSON.parse(options.body).sha, approvedHead);
    merged++;
    return respond({ merged: true, sha: "merged-commit" });
  });
  const { id } = await build.user("POST", "/api/build", { task: "Update the button" });
  const worker = "f".repeat(32);
  const auth = { method: "POST", headers: { authorization: `Bearer ${token}` } };
  await build.worker(auth, "/build-worker/poll", async () => ({ worker, protocol: 2 }));
  await build.worker(auth, "/build-worker/progress", async () => ({
    id, worker, stage: "testing", check: { attempt: 1, status: "passed", output: "All tests passed." },
  }));
  await build.worker(auth, "/build-worker/result", async () => ({
    id, worker, changes: [{ path: "public/app.css", content: "body { color: blue; }", mode: "100644" }],
  }));
  await assert.rejects(build.user("POST", "/api/build/deploy", { id }), /unavailable/);
  await build.user("POST", "/api/build/publish", { id });
  await assert.rejects(build.user("POST", "/api/build/deploy", { id }), /still pending/);
  ciPassed = true;
  head = "b".repeat(40);
  await assert.rejects(build.user("POST", "/api/build/deploy", { id }), /pull request changed/);
  head = approvedHead;
  assert.equal(merged, 0);
  assert.deepEqual(await build.user("POST", "/api/build/deploy", { id }), { mergeCommit: "merged-commit" });
  assert.equal(merged, 1);
  assert.equal((await build.user("GET", "/api/build")).job.state, "merged");
});
