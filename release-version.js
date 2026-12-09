import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const [major, minor, patch] = version.split(/[+-]/, 1)[0].split(".").map(Number);
const commitHash = /^[a-f0-9]{40}$/;

export function releaseVersion(commit, volume) {
  if (!commitHash.test(commit ?? "")) return version;
  const fallback = `${version.split("+", 1)[0]}+${commit.slice(0, 7)}`;
  if (!volume) return fallback;

  const file = join(volume, `kaia-versions-${major}.${minor}.json`);
  let releases = {};
  try {
    try {
      releases = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (!releases || typeof releases !== "object" || Array.isArray(releases) ||
        Object.entries(releases).some(([hash, number]) => !commitHash.test(hash) || !Number.isSafeInteger(number) || number < 1)) {
      throw Error("Invalid release version history.");
    }
    if (Object.hasOwn(releases, commit)) return `${major}.${minor}.${releases[commit]}`;

    const next = Object.values(releases).reduce((highest, number) => Math.max(highest, number), patch) + 1;
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      releases[commit] = next;
      writeFileSync(temporary, JSON.stringify(releases), { mode: 0o600, flush: true });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
    return `${major}.${minor}.${next}`;
  } catch (error) {
    console.warn("Kaia could not record the release version.", error.code ?? error.name);
    return fallback;
  }
}
