import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { maxTestOutput, testCommand } from "./build-protocol.js";

const exec = promisify(execFile);
const image = "node:24-bookworm";

export async function runChecks(worktree, docker = "docker") {
  const name = `kaia-check-${randomUUID()}`;
  const snapshot = join(worktree.parent, name);
  try {
    await worktree.snapshot(snapshot);
    const { stdout, stderr } = await exec(docker, [
      "run", "--rm", "--pull=never", "--name", name, "--network=none", "--read-only",
      "--user", "node", "--cap-drop=ALL", "--security-opt=no-new-privileges",
      "--memory=1g", "--cpus=2", "--pids-limit=128", "--tmpfs", "/tmp:rw,nosuid,nodev,size=256m,mode=1777",
      "--mount", `type=bind,"source=${snapshot.replaceAll('"', '""')}",target=/project,readonly`, "--workdir", "/project",
      image, "sh", "-c", testCommand,
    ], { windowsHide: true, timeout: 120_000, maxBuffer: 1_000_000 });
    return { status: "passed", output: (stdout + stderr).slice(-maxTestOutput) };
  } catch (error) {
    const result = (error.stdout ?? "") + (error.stderr ?? "");
    if (error.code === 1 && !error.killed) return { status: "failed", output: result.slice(-maxTestOutput) };
    const message = error.code === "ENOENT" || error.code === 125
      ? `Start Docker with Linux containers and run docker pull ${image} on the coding worker.`
      : "The isolated test command could not finish. Check the coding worker.";
    return { status: "unavailable", output: `${message}\n${result.slice(-(maxTestOutput - 200))}`.trimEnd() };
  } finally {
    // The Docker client can time out while its container is still running.
    await exec(docker, ["rm", "-f", name], { windowsHide: true, timeout: 10_000 }).catch(() => {});
    await rm(snapshot, { recursive: true, force: true });
  }
}
