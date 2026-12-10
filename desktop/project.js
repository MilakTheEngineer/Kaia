import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);

// A project may be an ordinary folder or a Git checkout.
export async function inspectProject(path, git = "git") {
  const root = await realpath(path);
  if (!(await lstat(root)).isDirectory()) throw Error("Choose a project folder.");
  try {
    const result = await exec(git, ["-C", root, "rev-parse", "--show-toplevel"], {
      timeout: 10_000,
      windowsHide: true,
      maxBuffer: 64_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    });
    return { root, gitRoot: await realpath(result.stdout.trim()) };
  } catch (error) {
    if (error.code === 128 || error.code === "ENOENT") return { root, gitRoot: null };
    throw error;
  }
}
