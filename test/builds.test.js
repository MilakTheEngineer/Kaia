import assert from "node:assert/strict";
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
