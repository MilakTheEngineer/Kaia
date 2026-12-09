import { execFile } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { validRepoPath } from "./build-protocol.js";

const exec = promisify(execFile);
const sha = /^[a-f0-9]{40}$/;
const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function registerPath(names, path) {
  const parts = path.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const name = parts.slice(0, i).join("/");
    const file = i === parts.length;
    const key = name.toLowerCase();
    const prior = names.get(key);
    if (prior && (prior.name !== name || prior.file || file)) {
      throw Error("The path conflicts with a file or directory in the worktree.");
    }
    names.set(key, { name, file });
  }
}

export async function withWorktree({ git = "git", repo, workspace }, { base, tree }, run) {
  if (!sha.test(base) || !sha.test(tree)) throw Error("Invalid build commit.");
  const parent = await mkdtemp(join(await realpath(workspace), "kaia-"));
  const checkout = join(parent, "checkout");
  const options = ["-c", "core.autocrlf=false", "-c", `core.hooksPath=${join(parent, "hooks")}`];
  const command = (cwd, args) => exec(git, [...options, ...args], {
    cwd, windowsHide: true, timeout: 60_000, maxBuffer: 1_000_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  let added = false;
  try {
    try {
      await command(repo, ["cat-file", "-e", `${base}^{commit}`]);
    } catch (error) {
      if (typeof error.code !== "number") throw error;
      await command(repo, ["fetch", "--no-tags", "origin", "refs/heads/main"]);
    }
    const resolved = await command(repo, ["rev-parse", `${base}^{tree}`]);
    if (resolved.stdout.trim() !== tree) throw Error("The checkout does not match the build tree.");
    await command(repo, ["worktree", "add", "--detach", checkout, base]);
    added = true;

    const listing = await command(checkout, ["ls-files", "--stage", "-z"]);
    const tracked = new Map();
    let names = new Map();
    for (const entry of listing.stdout.split("\0").filter(Boolean)) {
      const match = /^(100644|100755) [a-f0-9]{40} 0\t(.+)$/.exec(entry);
      const path = match?.[2];
      if (!validRepoPath(path)) throw Error("The checkout contains a path the worker cannot safely use.");
      registerPath(names, path);
      tracked.set(path, match[1]);
    }

    const originals = new Map();
    const changed = new Set();
    const newPaths = new Set();
    const read = async (path) => {
      if (!tracked.has(path) && !newPaths.has(path)) throw Error("Choose a path in the worktree.");
      const file = join(checkout, path);
      const stat = await lstat(file);
      if (!stat.isFile() || stat.size > 250_000) throw Error("This file is too large to edit as text.");
      const content = text.decode(await readFile(file));
      if (content.includes("\0")) throw Error("This file is not UTF-8 text.");
      return content;
    };

    const worktree = {
      parent,
      paths: () => [...tracked.keys(), ...newPaths].sort(),
      read,
      async search(query) {
        if (typeof query !== "string" || !query.trim() || query.length > 120 || /[\r\n\0]/.test(query)) {
          throw Error("Search needs one short line of text.");
        }
        try {
          const { stdout } = await command(checkout, ["grep", "--untracked", "-n", "-I", "-i", "-F", "-e", query, "--"]);
          return stdout.split(/\r?\n/).slice(0, 25).join("\n").slice(0, 4_000);
        } catch (error) {
          if (error.code === 1) return "No matches.";
          throw error;
        }
      },
      async apply(edits) {
        const pending = new Map();
        const pendingNames = new Map(names);
        for (const { path, find, replace } of edits) {
          if (!validRepoPath(path) || typeof find !== "string" || typeof replace !== "string" ||
              replace.includes("\0") || find === replace) throw Error("The patch contains an invalid edit.");
          if (/^\.github\/workflows\//i.test(path)) throw Error("The GitHub App cannot publish workflow changes.");
          const exists = tracked.has(path) || newPaths.has(path) || pending.has(path);
          if (!exists) {
            if (find !== "") throw Error("A new file requires an empty find string.");
            registerPath(pendingNames, path);
            pending.set(path, replace);
            continue;
          }
          if (!find) throw Error("Existing files require an exact search string.");
          const content = pending.has(path) ? pending.get(path) : await read(path);
          if (tracked.has(path) && !originals.has(path)) originals.set(path, content);
          const offset = content.indexOf(find);
          if (offset < 0 || content.indexOf(find, offset + 1) >= 0) {
            throw Error(`An edit in ${path} must match exactly once. Read that file and try again.`);
          }
          pending.set(path, content.slice(0, offset) + replace + content.slice(offset + find.length));
        }
        for (const [path, content] of pending) {
          const file = join(checkout, path);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, content, { flag: tracked.has(path) || newPaths.has(path) ? "w" : "wx" });
          changed.add(path);
          if (!tracked.has(path)) newPaths.add(path);
        }
        names = pendingNames;
      },
      async changes() {
        const results = await Promise.all([...changed].sort().map(async (path) => ({
          path, content: await read(path), mode: tracked.get(path) ?? "100644",
        })));
        return results.filter(({ path, content }) => content !== originals.get(path));
      },
      async snapshot(folder) {
        await mkdir(folder);
        for (const path of worktree.paths()) {
          const from = join(checkout, path);
          if (!(await lstat(from)).isFile()) throw Error("Only regular repository files can be tested.");
          const to = join(folder, path);
          await mkdir(dirname(to), { recursive: true });
          await copyFile(from, to);
        }
      },
    };
    return await run(worktree);
  } finally {
    if (added) await command(repo, ["worktree", "remove", "--force", checkout]);
    await rm(parent, { recursive: true, force: true });
  }
}
