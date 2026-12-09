import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runChecks } from "../build-checks.js";
import { runBuild } from "../build-worker.js";

test("Kaia finds a server file, adds a regression test, and repairs the failure in a disposable worktree", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "kaia-worker-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const repo = join(folder, "repo");
  const workspace = join(folder, "worktrees");
  await mkdir(join(repo, "public"), { recursive: true });
  await mkdir(workspace);
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: repo, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout.trim();
  };
  git("init", "--quiet");
  await writeFile(join(repo, "AGENTS.md"), "Keep Codex workflows familiar.\n");
  await writeFile(join(repo, "public", "app.js"), "");
  await writeFile(join(repo, "server.mjs"), "export const greeting = 'hi';\n");
  git("add", ".");
  git("-c", "user.name=Kaia Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "--quiet", "-m", "Fixture");
  const base = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  // The worktree should contain the recorded commit even if the primary checkout has local changes.
  await writeFile(join(repo, "server.mjs"), "export const greeting = 'uncommitted';\n");
  await writeFile(join(repo, "build.local.json"), "outside worktree");

  const addedTest = [
    "import assert from 'node:assert/strict';",
    "import { existsSync } from 'node:fs';",
    "import { networkInterfaces } from 'node:os';",
    "import { test } from 'node:test';",
    "import { greeting } from '../server.mjs';",
    "test('changes the greeting', () => assert.equal(greeting, 'hello'));",
    "test('only project files are visible', () => {",
    "  assert.equal(existsSync('.git'), false);",
    "  assert.equal(existsSync('build.local.json'), false);",
    "  if (process.platform === 'linux' && process.env.KAIA_DOCKER_TEST !== '1') {",
    "    assert.ok(Object.values(networkInterfaces()).flat().every((address) => address.internal));",
    "  }",
    "});",
    "",
  ].join("\n");
  const responses = [
    { action: "inspect", search: "greeting", reads: [{ path: "server.mjs" }] },
    { action: "edit", edits: [{ path: "test/greeting.test.mjs", find: "", replace: addedTest }] },
    { action: "edit", edits: [{ path: "server.mjs", find: "'hi'", replace: "'hello'" }] },
  ];
  const states = [];
  const result = await runBuild({ base, tree, task: "Change the greeting to hello." }, { repo, workspace }, {
    async report(stage, check) {
      states.push([stage, check?.status]);
    },
    async ask({ observations, agentInstructions, lastCheck }) {
      assert.match(agentInstructions, /Codex workflows/);
      if (responses.length === 2) {
        assert.match(observations[0].matches, /server\.mjs:1:/);
        assert.match(observations[1].content, /'hi'/);
      }
      if (responses.length === 1) {
        assert.equal(lastCheck.status, "failed");
        assert.match(lastCheck.output, /changes the greeting/);
      }
      return responses.shift();
    },
    check: process.env.KAIA_DOCKER_TEST === "1" ? runChecks : async (worktree) => {
      const snapshot = join(worktree.parent, `snapshot-${states.length}`);
      await worktree.snapshot(snapshot);
      const env = { ...process.env, KAIA_DOCKER_TEST: "1" };
      delete env.NODE_TEST_CONTEXT;
      const child = spawnSync(process.execPath, ["--test"], {
        cwd: snapshot, encoding: "utf8", env,
      });
      return { status: child.status === 0 ? "passed" : "failed", output: child.stdout + child.stderr };
    },
  });
  assert.deepEqual(states.filter(([, check]) => check), [
    ["testing", "running"], ["testing", "failed"], ["testing", "running"], ["testing", "passed"],
  ], JSON.stringify(result));
  assert.deepEqual(result.changes.map(({ path }) => path), ["server.mjs", "test/greeting.test.mjs"]);
  assert.equal(await readFile(join(repo, "server.mjs"), "utf8"), "export const greeting = 'uncommitted';\n");
  assert.deepEqual(await readdir(workspace), []);
  assert.equal(git("worktree", "list", "--porcelain").match(/^worktree /gm).length, 1);
});
