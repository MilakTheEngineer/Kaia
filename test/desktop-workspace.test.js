import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createKaiaClient, previewOrigin } from "../desktop/kaia-client.js";
import { createWorkspace } from "../desktop/workspace-core.js";

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), "kaia-desktop-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = join(folder, "workspace");
  await mkdir(root);
  return { folder, root };
}

test("a workspace locates tracked wording and previews a focused change in a large file", async (t) => {
  const { root } = await fixture(t);
  const target = join(root, "server.js");
  const original = "long section\n".repeat(620) + "The existing offline message.\n" + "later section\n".repeat(620);
  await writeFile(target, original);
  await writeFile(join(root, "untracked.txt"), "The existing offline message.");
  execFileSync("git", ["init", "-q", root]);
  execFileSync("git", ["-C", root, "add", "server.js"]);
  const workspace = createWorkspace();
  await workspace.chooseFolder(root);
  const prompt = "Improve “The existing offline message.”";
  const preview = await workspace.propose(prompt, async (source) => {
    assert.match(source, /File: server\.js/);
    assert.match(source, /The existing offline message\./);
    assert.ok(source.length < 8_000);
    return JSON.stringify({ edits: [{ find: "The existing offline message.", replace: "The connection is unavailable." }] });
  });
  assert.equal(preview.draft.name, "server.js");
  assert.equal(preview.draft.lines.find(({ kind }) => kind === "add").text, "The connection is unavailable.");
  assert.equal(await readFile(target, "utf8"), original);
  await workspace.apply(preview.draft.id);
  assert.equal(await readFile(target, "utf8"), original.replace("The existing offline message.", "The connection is unavailable."));
});

test("the workspace previews changes before saving them and preserves UTF-8 BOM and CRLF", async (t) => {
  const { root } = await fixture(t);
  const file = join(root, "notes.md");
  const other = join(root, "other.txt");
  const original = "\uFEFF# Notes\r\nDraft wording\r\n";
  await writeFile(file, original);
  await writeFile(other, "Other file");
  const workspace = createWorkspace();
  await workspace.chooseFolder(root);
  await workspace.chooseFile(file);

  const preview = await workspace.propose("Change Draft wording to Final wording.", async (prompt) => {
    assert.match(prompt, /File: notes\.md/);
    assert.match(prompt, /# Notes\nDraft wording\n/);
    assert.doesNotMatch(prompt, /Other file/);
    return JSON.stringify({ edits: [{ find: "Draft wording\n", replace: "Final wording\n" }] });
  });
  assert.deepEqual(preview.draft.lines, [
    { kind: "context", text: "# Notes" },
    { kind: "remove", text: "Draft wording" },
    { kind: "add", text: "Final wording" },
  ]);
  assert.equal(await readFile(file, "utf8"), original);
  await assert.rejects(workspace.apply("unreviewed"), /Review the current change/);
  const saved = await workspace.apply(preview.draft.id);
  assert.equal(saved.draft, null);
  assert.equal(await readFile(file, "utf8"), "\uFEFF# Notes\r\nFinal wording\r\n");
  assert.equal(await readFile(other, "utf8"), "Other file");
});

test("the workspace rejects escapes and preserves a file modified outside Kaia", async (t) => {
  const { folder, root } = await fixture(t);
  const file = join(root, "notes.txt");
  const outside = join(folder, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "private.txt"), "Outside workspace");
  await writeFile(file, "Original");

  const workspace = createWorkspace();
  await workspace.chooseFolder(root);
  await assert.rejects(workspace.chooseFile(join(outside, "private.txt")), /inside the selected workspace/);
  await workspace.chooseFile(file);
  const preview = await workspace.propose("Update the note.", () =>
    JSON.stringify({ edits: [{ find: "Original", replace: "Reviewed" }] }));
  await writeFile(file, "Changed in another editor");
  await assert.rejects(workspace.apply(preview.draft.id), /file changed on disk/);
  assert.equal(await readFile(file, "utf8"), "Changed in another editor");
  workspace.clear();
  await assert.rejects(workspace.apply(preview.draft.id), /Review the current change/);
});

test("the workspace rejects a directory link to files outside the selected folder", async (t) => {
  const { folder, root } = await fixture(t);
  const outside = join(folder, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "private.txt"), "Outside workspace");
  try {
    await symlink(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (process.platform !== "win32" || !["EPERM", "EACCES"].includes(error.code)) throw error;
    t.skip("Windows sandbox prevents creating a junction.");
    return;
  }
  const workspace = createWorkspace();
  await workspace.chooseFolder(root);
  await assert.rejects(workspace.chooseFile(join(root, "linked", "private.txt")), /inside the selected workspace/);
});

test("desktop requests use the Kaia session and follow only the allowed chat routes", async () => {
  const id = "a".repeat(32);
  const projectId = "12345678-1234-1234-1234-123456789abc";
  const session = "test_session";
  const origin = previewOrigin("http://127.0.0.1:4400");
  assert.throws(() => previewOrigin("https://example.com"), /loopback/);
  const calls = [];
  const client = createKaiaClient(origin, async (url, options) => {
    assert.equal(url.origin, origin);
    assert.equal(options.redirect, "error");
    calls.push(url.pathname);
    if (url.pathname === "/api/login") {
      return Response.json({ signedIn: true }, { headers: { "Set-Cookie": `home-ai=${session}; Path=/; HttpOnly` } });
    }
    assert.equal(options.headers.Cookie, `home-ai=${session}`);
    if (url.pathname === "/api/chat") {
      assert.equal(JSON.parse(options.body).messages[0].content, "Edit selection");
      return Response.json({ id }, { status: 202 });
    }
    if (url.pathname === `/api/conversations/${projectId}`) {
      return Response.json({
        messages: [{ search: { sources: [
          { url: "https://example.org/citation" },
          { url: "file:///C:/private.txt" },
          { url: "https://credentials@example.org/" },
        ] } }],
      });
    }
    if (url.pathname === "/api/logout") return Response.json({ signedIn: false });
    return Response.json({ state: "complete", reply: '{"edits":[]}' });
  });
  assert.equal((await client.request("GET", "//example.com/api/session")).status, 404);
  await assert.rejects(client.ask("qwen", "Edit selection"), /Sign in/);
  await client.request("POST", "/api/login", { password: "fixture" });
  assert.equal(await client.ask("qwen", "Edit selection"), '{"edits":[]}');
  assert.equal((await client.request("GET", "/api/projects")).status, 200);
  assert.equal((await client.request("POST", `/api/projects/${projectId}/sources`, { files: [] })).status, 200);
  assert.equal((await client.request("GET", `/api/conversations/${projectId}`)).status, 200);
  assert.equal(client.canOpenSource("https://example.org/citation"), true);
  assert.equal(client.canOpenSource("https://example.org/other"), false);
  assert.equal(client.canOpenSource("file:///C:/private.txt"), false);
  assert.equal(client.canOpenSource("https://credentials@example.org/"), false);
  assert.equal((await client.request("POST", "/api/conversations/search", { query: "edit" })).status, 200);
  assert.equal((await client.request("GET", "/api/conversations/archived")).status, 200);
  assert.equal((await client.request("POST", `/api/conversations/${projectId}/archive`, {})).status, 200);
  assert.equal((await client.request("POST", `/api/conversations/${projectId}/unarchive`, {})).status, 200);
  assert.equal((await client.request("POST", `/api/conversations/${projectId}/delete`, {})).status, 200);
  assert.equal((await client.request("POST", `/api/projects/${projectId}/unrecognized`, {})).status, 404);
  await client.request("POST", "/api/logout", {});
  assert.equal(client.canOpenSource("https://example.org/citation"), false);
  assert.equal(client.signedIn(), false);
  assert.deepEqual(calls, [
    "/api/login", "/api/chat", `/api/chat/${id}`, "/api/projects",
    `/api/projects/${projectId}/sources`, `/api/conversations/${projectId}`, "/api/conversations/search",
    "/api/conversations/archived", `/api/conversations/${projectId}/archive`, `/api/conversations/${projectId}/unarchive`,
    `/api/conversations/${projectId}/delete`, "/api/logout",
  ]);
});
