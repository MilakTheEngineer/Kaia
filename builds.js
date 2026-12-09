import { createSign, randomUUID, timingSafeEqual } from "node:crypto";
import { dirname } from "node:path";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { maxTestAttempts, maxTestOutput, validChanges, validDiffs, workerProtocol } from "./build-protocol.js";

const repo = "MilakTheEngineer/Kaia";
const legacyFiles = ["public/index.html", "public/app.css", "public/app.js"];
const ttl = 20 * 60_000;
const maxFollowups = 12;
const requestId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const followupsFor = (job) => job.followups ?? [];
const steerable = (job) => job.state === "queued" || job.state === "review" || (job.state === "running" && job.steering);

async function github(path, { token, method = "GET", data } = {}) {
  const response = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    method, redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Kaia",
      ...(token && { Authorization: `Bearer ${token}` }) },
    ...(data && { body: JSON.stringify(data) }),
  });
  if (!response.ok) return { status: response.status };
  return { status: response.status, data: await response.json() };
}

async function installationToken({ appId, installationId, privateKey }) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signed = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: appId, iat: now - 30, exp: now + 300 })}`;
  const jwt = `${signed}.${createSign("RSA-SHA256").update(signed).sign(privateKey, "base64url")}`;
  const response = await fetch(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: { Authorization: `Bearer ${jwt}`, "User-Agent": "Kaia", Accept: "application/vnd.github+json" },
    body: JSON.stringify({ repositories: ["Kaia"], permissions: { contents: "write", pull_requests: "write" } }),
  });
  if (!response.ok) throw Error("GitHub rejected the Kaia App installation.");
  return (await response.json()).token;
}

export function createBuilds({ token, file, githubApp, RequestError }) {
  if (!token && !file) return null;
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(token ?? "") || !file) throw Error("Set both KAIA_BUILD_TOKEN and KAIA_BUILD_FILE.");
  const expected = Buffer.from(`Bearer ${token}`);
  let job;
  try { job = JSON.parse(readFileSync(file, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
  mkdirSync(dirname(file), { recursive: true });
  let creating = false;
  let publishing = false;

  function save(next) {
    writeFileSync(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    job = next;
  }
  function refresh() {
    if (job && ["queued", "running"].includes(job.state) && Date.now() >= job.expires) {
      save({ ...job, state: "error", error: "The coding worker timed out." });
    }
  }
  async function publish() {
    const token = await installationToken(githubApp);
    const revision = followupsFor(job).length;
    const branch = revision ? `kaia/${job.id}-${revision}` : `kaia/${job.id}`;
    const branchPath = `/git/ref/heads/${branch}`;
    const existing = await github(branchPath, { token });
    if (existing.status !== 200 && existing.status !== 404) throw Error("GitHub could not check the feature branch.");
    const tree = await github("/git/trees", { token, method: "POST", data: {
      base_tree: job.tree, tree: job.changes.map(({ path, content, mode = "100644" }) => ({ path, content, type: "blob", mode })),
    } });
    if (!tree.data?.sha) throw Error("GitHub could not create the patch tree.");
    let head = existing.data?.object?.sha;
    if (existing.status === 404) {
      const commit = await github("/git/commits", { token, method: "POST", data: {
        message: "Propose Kaia change", parents: [job.base], tree: tree.data.sha,
      } });
      if (!commit.data?.sha) throw Error("GitHub could not commit the patch.");
      const ref = await github("/git/refs", { token, method: "POST", data: { ref: `refs/heads/${branch}`, sha: commit.data.sha } });
      if (!ref.data?.ref) throw Error("GitHub could not create the feature branch.");
      head = commit.data.sha;
    } else {
      if (!/^[a-f0-9]{40}$/.test(head ?? "")) throw Error("GitHub returned an invalid feature branch.");
      const { data: commit } = await github(`/git/commits/${head}`, { token });
      if (commit?.tree?.sha !== tree.data.sha || commit.parents?.length !== 1 || commit.parents[0].sha !== job.base) {
        throw new RequestError(409, "The GitHub branch differs from the proposed patch.");
      }
    }
    const query = new URLSearchParams({ state: "open", head: `MilakTheEngineer:${branch}`, base: "main" });
    const prs = await github(`/pulls?${query}`, { token });
    if (!Array.isArray(prs.data)) throw Error("GitHub could not look up the pull request.");
    const pr = prs.data[0] ?? (await github("/pulls", { token, method: "POST", data: {
      draft: false, title: job.task.split(/\r?\n/, 1)[0].slice(0, 120), head: branch, base: "main",
      body: "Proposed by Kaia. Review the patch and CI results before merging.",
    } })).data;
    if (!pr?.html_url || !Number.isSafeInteger(pr.number) || pr.head?.sha !== head) {
      throw Error("GitHub could not open the pull request for this patch.");
    }
    return { url: pr.html_url, number: pr.number, head };
  }
  async function deploy() {
    const token = await installationToken(githubApp);
    const { data: pr } = await github(`/pulls/${job.number}`, { token });
    if (pr?.head?.sha !== job.head || pr.base?.ref !== "main") {
      throw new RequestError(409, "The GitHub pull request changed. Check it before deploying.");
    }
    if (pr.merged) return pr.merge_commit_sha;
    if (pr.state !== "open" || pr.draft) throw new RequestError(409, "The GitHub pull request must be open and ready for review.");
    const query = new URLSearchParams({ event: "pull_request", head_sha: job.head, per_page: "1" });
    const checks = await github(`/actions/workflows/ci.yml/runs?${query}`);
    const run = checks.data?.workflow_runs?.[0];
    if (run?.conclusion !== "success") {
      throw new RequestError(409, run?.status === "completed"
        ? "GitHub tests did not pass. Check the pull request for details."
        : "GitHub tests are still pending. Try Deploy change again once they pass.");
    }
    const merge = await github(`/pulls/${job.number}/merge`, {
      token, method: "PUT", data: { sha: job.head, merge_method: "merge" },
    });
    if (!merge.data?.merged || !merge.data.sha) throw new RequestError(409, "GitHub could not merge this change. Check the pull request.");
    return merge.data.sha;
  }
  return {
    async user(method, path, body) {
      refresh();
      if (method === "GET" && path === "/api/build") {
        if (!job) return { enabled: true, canPublish: Boolean(githubApp) };
        const { sources, worker, draft, ...visible } = job;
        return { enabled: true, canPublish: Boolean(githubApp),
          job: { ...visible, canSteer: Boolean(steerable(job) && followupsFor(job).length < maxFollowups) } };
      }
      if (method !== "POST") throw new RequestError(404, "Unknown build route.");
      if (path === "/api/build") {
        if (creating || publishing || ["queued", "running", "review"].includes(job?.state) ||
            (job?.state === "published" && job.number)) {
          throw new RequestError(409, "Finish or discard the current build first.");
        }
        const task = typeof body.task === "string" ? body.task.trim() : "";
        if (!task || task.length > 1200) throw new RequestError(400, "Describe a change in 1–1200 characters.");
        creating = true;
        try {
          const head = (await github("/commits/main")).data;
          if (!head?.sha || !head.commit?.tree?.sha) throw Error("GitHub could not resolve main.");
          save({ id: randomUUID(), task, state: "queued", expires: Date.now() + ttl, base: head.sha, tree: head.commit.tree.sha });
          return { id: job.id };
        } finally { creating = false; }
      }
      if (creating || publishing) throw new RequestError(409, "Wait for the current operation.");
      if (!job || body.id !== job.id) throw new RequestError(404, "Build not found.");
      if (path === "/api/build/steer") {
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (typeof body.messageId !== "string" || !requestId.test(body.messageId) || !text || text.length > 1200) {
          throw new RequestError(400, "Enter a follow-up in 1–1200 characters.");
        }
        const followups = followupsFor(job);
        const previous = followups.find(({ id }) => id === body.messageId);
        if (previous?.text === text) return { received: true };
        if (previous || !steerable(job) || followups.length >= maxFollowups) {
          throw new RequestError(409, "This build cannot accept another follow-up.");
        }
        const next = { ...job, followups: [...followups, { id: body.messageId, text }], check: undefined, checks: [],
          expires: Date.now() + ttl };
        if (job.state === "review") {
          save({ ...next, state: "queued", stage: undefined, worker: undefined, draft: job.changes,
            changes: undefined, diffs: undefined });
        } else {
          save(next);
        }
        return { received: true };
      }
      if (path === "/api/build/discard" && job.state === "published" && job.number && githubApp) {
        publishing = true;
        try {
          const token = await installationToken(githubApp);
          const pr = await github(`/pulls/${job.number}`, { token, method: "PATCH", data: { state: "closed" } });
          if (pr.data?.state !== "closed") throw new RequestError(409, "GitHub could not close this pull request.");
          save({ id: job.id, state: "discarded" });
          return { discarded: true };
        } finally {
          publishing = false;
        }
      }
      if (path === "/api/build/discard" && !["published", "merged", "discarded"].includes(job.state)) {
        save({ id: job.id, state: "discarded" });
        return { discarded: true };
      }
      if (path === "/api/build/publish" && job.state === "review" && githubApp) {
        if ((body.revision ?? 0) !== followupsFor(job).length) {
          throw new RequestError(409, "The patch changed. Review Changes before opening a pull request.");
        }
        publishing = true;
        try {
          const pullRequest = await publish();
          const { sources, ...record } = job;
          save({ ...record, ...pullRequest, state: "published" });
          return pullRequest;
        } finally { publishing = false; }
      }
      if (path === "/api/build/deploy" && job.state === "published" && job.number && githubApp) {
        publishing = true;
        try {
          const mergeCommit = await deploy();
          save({ ...job, state: "merged", mergeCommit });
          return { mergeCommit };
        } finally {
          publishing = false;
        }
      }
      throw new RequestError(409, "This action is unavailable for the current build.");
    },
    async worker(req, path, readJson) {
      const credential = Buffer.from(req.headers.authorization ?? "");
      if (credential.length !== expected.length || !timingSafeEqual(credential, expected)) throw new RequestError(401, "Invalid build worker.");
      if (req.method !== "POST") throw new RequestError(405, "Use POST.");
      const body = await readJson(req);
      if (typeof body.worker !== "string" || !/^[0-9a-f]{32}$/.test(body.worker)) throw new RequestError(400, "Invalid worker ID.");
      refresh();
      if (path === "/build-worker/poll") {
        if (!job || (job.state !== "queued" && !(job.state === "running" && job.worker === body.worker))) return { job: null };
        if (body.protocol !== workerProtocol && !job.sources) return { job: null };
        const steering = body.protocol === workerProtocol && body.steering === true;
        const followups = followupsFor(job);
        if (!steering && followups.length) return { job: null };
        if (job.state === "queued") {
          const { sources, ...record } = job;
          save({ ...record, ...(body.protocol !== workerProtocol && { sources }), steering,
            worker: body.worker, state: "running", expires: Date.now() + ttl });
        }
        const { id, task, base, tree, sources, draft } = job;
        return { job: sources ? { id, task, sources } : { id, task, base, tree, ...(steering && { followups, draft }) } };
      }
      if (!["/build-worker/progress", "/build-worker/result"].includes(path) ||
          !job || job.id !== body.id || job.worker !== body.worker) throw new RequestError(404, "Build not found.");
      const followups = followupsFor(job);
      const stale = job.steering && body.revision !== followups.length;
      if (path === "/build-worker/progress") {
        if (job.state !== "running" || job.sources) throw new RequestError(409, "Build is no longer running.");
        if (!["checkout", "editing", "testing", "repairing"].includes(body.stage) ||
            (body.check && (!Number.isInteger(body.check.attempt) || body.check.attempt < 1 || body.check.attempt > maxTestAttempts ||
              !["running", "passed", "failed", "unavailable"].includes(body.check.status) ||
              typeof body.check.output !== "string" || body.check.output.length > maxTestOutput))) {
          throw new RequestError(400, "Invalid build progress.");
        }
        const check = body.check && !stale
          ? { attempt: body.check.attempt, status: body.check.status, output: body.check.output } : undefined;
        const checks = check
          ? [...(job.checks ?? []).filter((entry) => entry.attempt !== check.attempt), check].sort((a, b) => a.attempt - b.attempt)
          : job.checks;
        save({ ...job, stage: body.stage, check: check ?? job.check, checks, expires: Date.now() + ttl });
        return { received: true, ...(job.steering && { followups }) };
      }
      if (["review", "error", "published", "merged"].includes(job.state)) return { received: true };
      if (job.state !== "running") throw new RequestError(409, "Build is no longer running.");
      const changes = Array.isArray(body.changes) && body.changes.map((entry) => ({
        path: entry?.path, content: entry?.content, mode: job.sources ? "100644" : entry?.mode,
      }));
      if (stale) {
        save({ ...job, worker: undefined, state: "queued", stage: undefined, check: undefined, checks: [],
          draft: validChanges(changes) ? changes : job.draft, expires: Date.now() + ttl });
        return { received: true };
      }
      if (body.error === true) {
        const error = ({
          checkout: "The coding worker could not check out the requested commit.",
          editing: "The coding worker could not produce a valid patch.",
          testing: "The isolated test runner could not complete the checks.",
          reviewing: "The coding worker could not prepare the file diffs.",
          failed: "Tests still fail after repair attempts. See the test output.",
        })[body.reason] ?? "The coding worker could not complete the build.";
        save({ ...job, state: "error", error });
        return { received: true };
      }
      if (!validChanges(changes) || (job.sources
        ? changes.some(({ path }) => !legacyFiles.includes(path) || !job.sources.some((source) => source.path === path))
        : job.check?.status !== "passed")) {
        throw new RequestError(400, "Submit a valid patch after the local checks pass.");
      }
      const diffs = Array.isArray(body.diffs) && body.diffs.map((item) => ({
        path: item?.path, patch: item?.patch, truncated: item?.truncated,
      }));
      if (job.steering && !validDiffs(diffs, changes)) throw new RequestError(400, "Submit a diff for each changed file.");
      save({ ...job, state: "review", draft: undefined, changes, diffs: job.steering ? diffs : undefined });
      return { received: true };
    },
  };
}
