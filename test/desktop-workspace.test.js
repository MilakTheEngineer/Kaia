import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createKaiaClient, previewOrigin } from "../desktop/kaia-client.js";
import { createProjectChat } from "../desktop/workspace-core.js";

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), "kaia-desktop-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = join(folder, "workspace");
  await mkdir(root);
  return { folder, root };
}

test("a project chat finds a large source file from a plain-language request and previews the edit", async (t) => {
  const { root } = await fixture(t);
  await mkdir(join(root, "public"));
  const target = join(root, "public", "app.css");
  const original = "/* first section */\n".repeat(620) + "--dark-accent: #bde5c7;\n" + "/* later section */\n".repeat(620);
  await writeFile(target, original);
  await writeFile(join(root, "notes.md"), "Accent colours are set in the stylesheet.");
  await writeFile(join(root, ".env"), "DARK_ACCENT=PRIVATE_MARKER");
  execFileSync("git", ["init", "-q", root]);
  execFileSync("git", ["-C", root, "add", "public/app.css", "notes.md", ".env"]);
  const chat = createProjectChat();
  await chat.chooseFolder(root);
  const preview = await chat.propose("Make Kaia's dark-mode accent purple.", async (source) => {
    assert.match(source, /File: public\/app\.css/);
    assert.match(source, /--dark-accent: #bde5c7;/);
    assert.doesNotMatch(source, /PRIVATE_MARKER/);
    assert.ok(source.length < 8_000);
    return JSON.stringify({ file: "public/app.css", edits: [{ find: "#bde5c7", replace: "#c4b5fd" }] });
  });
  assert.equal(preview.draft.name, "public/app.css");
  assert.equal(preview.draft.lines.find(({ kind }) => kind === "add").text, "--dark-accent: #c4b5fd;");
  assert.equal(await readFile(target, "utf8"), original);
  await chat.apply(preview.draft.id);
  assert.equal(await readFile(target, "utf8"), original.replace("#bde5c7", "#c4b5fd"));
});

test("a project chat searches readable files and previews a new source file without overwriting", async (t) => {
  const { root } = await fixture(t);
  await writeFile(join(root, "existing.js"), "const accent = 'green';\n");
  await writeFile(join(root, ".env"), "accent=private");
  const chat = createProjectChat();
  await chat.chooseFolder(root);
  const unexpected = () => assert.fail("A literal file search should run locally.");
  const found = await chat.propose('Search project files for "accent"', unexpected);
  assert.equal(found.answer, "- existing.js:1");
  const named = await chat.propose("Find files named existing.js", unexpected);
  assert.equal(named.answer, "- existing.js");
  const propose = (create) => chat.propose("Add a helper.", async () =>
    JSON.stringify({ create, content: "export const answer = 42;\n" }));
  await assert.rejects(propose("../escaped.js"), /inside the project/);
  await assert.rejects(propose("existing.js"), /already exists/);
  const preview = await propose("helper.js");
  assert.deepEqual(preview.draft.lines, [{ kind: "add", text: "export const answer = 42;" }]);
  await assert.rejects(readFile(join(root, "helper.js")), { code: "ENOENT" });
  await chat.apply(preview.draft.id);
  assert.equal(await readFile(join(root, "helper.js"), "utf8"), "export const answer = 42;\n");
});

test("a download needs approval before fetching and never overwrites the destination", async (t) => {
  const { root } = await fixture(t);
  const calls = [];
  const chat = createProjectChat({ fetchFile: async (url) => {
    calls.push(url);
    return Buffer.from([0b10101010, 0b01010101]);
  } });
  await chat.chooseFolder(root);
  const unexpected = () => assert.fail("Downloads should only use the user's stated URL.");
  await assert.rejects(chat.propose("Download https://127.0.0.1/report", unexpected), /public HTTPS/);
  await assert.rejects(chat.propose("Download https://example.org/report as ../report.pdf", unexpected), /inside the project/);
  const command = "Download https://example.org/report as report.pdf";
  const first = await chat.propose(command, unexpected);
  assert.equal(first.draft.url, "https://example.org/report");
  assert.deepEqual(calls, []);
  chat.discard(first.draft.id);
  const second = await chat.propose(command, unexpected);
  await writeFile(join(root, "report.pdf"), "Already here");
  await assert.rejects(chat.apply(second.draft.id), /already exists/);
  assert.deepEqual(calls, []);
  assert.equal(await readFile(join(root, "report.pdf"), "utf8"), "Already here");
  const third = await chat.propose("Download https://example.org/other.pdf", unexpected);
  await chat.apply(third.draft.id);
  assert.deepEqual(calls, ["https://example.org/other.pdf"]);
  assert.deepEqual(await readFile(join(root, "other.pdf")), Buffer.from([170, 85]));
});

test("project web search sends the original question and returns source links", async (t) => {
  const { root } = await fixture(t);
  await writeFile(join(root, "local.md"), "PRIVATE_MARKER is project data.");
  const chat = createProjectChat();
  await chat.chooseFolder(root);
  const sources = [{ id: 1, url: "https://example.org/release" }];
  const ask = async () => '{"search":true}';
  for (const question of ["Search the internet for the latest release", "What released today?"]) {
    const reply = await chat.propose(question, ask, "private history", async (query) => {
      assert.equal(query, question);
      return { answer: "Public release notes [1].", search: { sources } };
    });
    assert.equal(reply.answer, "Public release notes [1].");
    assert.deepEqual(reply.search.sources, sources);
  }
});

test("the workspace previews changes before saving them and preserves UTF-8 BOM and CRLF", async (t) => {
  const { root } = await fixture(t);
  const file = join(root, "notes.md");
  const other = join(root, "other.txt");
  const original = "\uFEFF# Notes\r\nDraft wording\r\n";
  await writeFile(file, original);
  await writeFile(other, "Other file");
  const workspace = createProjectChat();
  await workspace.chooseFolder(root);

  const preview = await workspace.propose("Change Draft wording to Final wording.", async (prompt) => {
    assert.match(prompt, /File: notes\.md/);
    assert.match(prompt, /# Notes\nDraft wording\n/);
    return JSON.stringify({ file: "notes.md", edits: [{ find: "Draft wording\n", replace: "Final wording\n" }] });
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

  const workspace = createProjectChat();
  await workspace.chooseFolder(root);
  await assert.rejects(workspace.propose("Edit the outside file.", () =>
    JSON.stringify({ file: "../outside/private.txt", edits: [{ find: "Outside workspace", replace: "Edited" }] })),
  /could not identify an editable file/);
  const preview = await workspace.propose("Update the note.", () =>
    JSON.stringify({ file: "notes.txt", edits: [{ find: "Original", replace: "Reviewed" }] }));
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
  const workspace = createProjectChat();
  await workspace.chooseFolder(root);
  await assert.rejects(workspace.propose("Edit private.txt.", (source) => {
    assert.doesNotMatch(source, /Outside workspace/);
    return JSON.stringify({ file: "linked/private.txt", edits: [{ find: "Outside workspace", replace: "Edited" }] });
  }), /could not identify an editable file/);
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
