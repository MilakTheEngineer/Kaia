export const workerProtocol = 2;
export const testCommand = "node --check public/app.js && node --test";
export const maxTestAttempts = 3;
export const maxTestOutput = 4_000;
export const maxPatchBytes = 100_000;
export const maxDiffBytes = 160_000;
export const maxChangedFiles = 20;
export const maxBuildResultBytes = maxPatchBytes + maxDiffBytes + 4_096;

export function validDiffs(diffs, changes) {
  return Array.isArray(diffs) && diffs.length === changes.length && diffs.every((diff, index) =>
    diff?.path === changes[index].path && typeof diff.patch === "string" && typeof diff.truncated === "boolean") &&
    Buffer.byteLength(JSON.stringify(diffs)) <= maxDiffBytes;
}

export function validRepoPath(path) {
  return typeof path === "string" && path.length > 0 && path.length <= 240 && path.split("/").every((part) =>
    /^[a-z0-9_. -]+$/i.test(part) && !/[. ]$/.test(part) && !/^\.git$/i.test(part) &&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(part));
}

export function validChanges(changes) {
  return Array.isArray(changes) && changes.length > 0 && changes.length <= maxChangedFiles &&
    changes.every((change) => validRepoPath(change?.path) && typeof change.content === "string" &&
      !change.content.includes("\0") && ["100644", "100755"].includes(change.mode)) &&
    new Set(changes.map(({ path }) => path.toLowerCase())).size === changes.length &&
    Buffer.byteLength(JSON.stringify(changes)) <= maxPatchBytes;
}
