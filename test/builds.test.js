import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createBuilds } from "../builds.js";

test("a UI proposal survives restart, rejects paths outside the workspace, and can be discarded", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "kaia-build-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async (url) => {
    const content = url.endsWith("/commits/main")
      ? { sha: "test-commit", commit: { tree: { sha: "test-tree" } } }
      : { size: 6, encoding: "base64", content: Buffer.from("source").toString("base64") };
    return Response.json(content);
  });
  const token = "x".repeat(43);
  const options = { token, file: join(folder, "state.json"), RequestError: Error };
  const first = createBuilds(options);
  const { id } = await first.user("POST", "/api/build", { task: "Update the send button" });
  const read = (data) => async () => data;
  const auth = { method: "POST", headers: { authorization: `Bearer ${token}` } };
  const worker = "f".repeat(32);
  const resumed = createBuilds(options);
  await assert.rejects(resumed.worker({ ...auth, headers: {} }, "/build-worker/poll", read({ worker })));
  const claimed = await resumed.worker(auth, "/build-worker/poll", read({ worker }));
  assert.equal(claimed.job.id, id);
  assert.equal(claimed.job.sources.length, 3);
  await assert.rejects(resumed.worker(auth, "/build-worker/result", read({
    id, worker, changes: [{ path: "../server.js", content: "blocked" }],
  })));
  await resumed.worker(auth, "/build-worker/result", read({
    id, worker, changes: [{ path: "public/app.css", content: "body { color: blue; }" }],
  }));
  const ready = await createBuilds(options).user("GET", "/api/build");
  assert.equal(ready.job.state, "review");
  assert.equal(ready.job.changes[0].path, "public/app.css");
  await resumed.user("POST", "/api/build/discard", { id });
  assert.equal((await resumed.user("GET", "/api/build")).job.state, "discarded");
});

test("deployment requires successful CI and merges only the reviewed GitHub commit", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "kaia-deploy-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const token = "x".repeat(43);
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  class RequestError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }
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
    if (pathname.includes("/contents/")) return respond({ size: 6, encoding: "base64", content: "c291cmNl" });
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
  await build.worker(auth, "/build-worker/poll", async () => ({ worker }));
  await build.worker(auth, "/build-worker/result", async () => ({
    id, worker, changes: [{ path: "public/app.css", content: "body { color: blue; }" }],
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
