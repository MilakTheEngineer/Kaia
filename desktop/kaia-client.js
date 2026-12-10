import { setTimeout as delay } from "node:timers/promises";

export const productionOrigin = "https://local-ai-production-cfd90231.up.railway.app";

const routes = {
  GET: /^\/api\/(?:session|status|build|projects|conversations\/(?:archived|[\da-f-]{36})|chat\/[A-Za-z0-9_-]{32})$/,
  POST: /^\/api\/(?:login|logout|account\/password|chat|build(?:\/(?:steer|discard|publish|deploy))?|projects(?:\/[\da-f-]{36}\/(?:settings|sources(?:\/[\da-f-]{36}\/remove)?))?|conversations\/(?:search|[\da-f-]{36}\/(?:archive|unarchive|delete)))$/,
};
const retryable = new Set([502, 503, 504]);

export function previewOrigin(value) {
  if (!value) return productionOrigin;
  const target = new URL(value);
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || value !== target.origin) {
    throw Error("Use a loopback HTTP origin for the desktop preview.");
  }
  return target.origin;
}

export function createKaiaClient(origin = productionOrigin, fetcher = fetch, sessionStore) {
  let cookie = "";
  let confirmed = false;
  let session = 0;
  const sourceLinks = new Set();
  const sessionCookie = /^(?:__Host-home-ai|home-ai)=[A-Za-z0-9_-]{1,128}$/;
  const saved = sessionStore?.read();
  if (sessionCookie.test(saved ?? "")) cookie = saved;

  async function request(method, path, body) {
    if (!routes[method]?.test(path)) return { status: 404, data: { error: "Unknown Kaia route." } };
    const sentCookie = cookie;
    const sentSession = session;
    let response;
    let data;
    try {
      response = await fetcher(new URL(path, origin), {
        method, redirect: "error", signal: AbortSignal.timeout(12_000),
        headers: {
          Accept: "application/json", ...(sentCookie && { Cookie: sentCookie }),
          ...(method === "POST" && { "Content-Type": "application/json", Origin: origin }),
        },
        ...(method === "POST" && { body: JSON.stringify(sessionStore &&
          ["/api/login", "/api/account/password"].includes(path) ? { ...body, remember: true } : body) }),
      });
      data = await response.json();
    } catch {
      return { status: 502, data: { error: "Could not reach Kaia." } };
    }
    if (method === "POST" && ["/api/login", "/api/account/password"].includes(path) && response.ok) {
      const value = response.headers.getSetCookie().find((entry) => /^(?:__Host-home-ai|home-ai)=/.test(entry));
      const replacement = value?.split(";")[0];
      if (path === "/api/login" || replacement) {
        cookie = sessionCookie.test(replacement ?? "") ? replacement : "";
        confirmed = false;
        if (/;\s*Max-Age=\d{4,}(?:;|$)/i.test(value ?? "")) sessionStore?.write(cookie);
        else sessionStore?.write("");
        sourceLinks.clear();
        session++;
      }
    } else if (sentCookie === cookie && ((method === "POST" && path === "/api/logout" && response.ok) ||
        (response.status === 401 && path !== "/api/login") ||
        (path === "/api/session" && data.signedIn === false && sentCookie))) {
      cookie = "";
      confirmed = false;
      sessionStore?.write("");
      sourceLinks.clear();
      session++;
    }
    if (path === "/api/session" && sentSession === session && response.ok) {
      confirmed = data.signedIn === true && data.mustChangePassword !== true;
    }
    if (method === "GET" && cookie && sentSession === session && response.ok &&
        /^\/api\/(?:chat\/[-\w]+|conversations\/[\da-f-]{36})$/.test(path)) {
      const replies = Array.isArray(data?.messages) ? data.messages : [data];
      for (const reply of replies) {
        for (const { url } of reply?.search?.sources ?? []) {
          const link = typeof url === "string" && URL.parse(url);
          if (!link || !["https:", "http:"].includes(link.protocol) || link.username || link.password) continue;
          sourceLinks.add(link.href);
          if (sourceLinks.size > 256) sourceLinks.delete(sourceLinks.values().next().value);
        }
      }
    }
    return { status: response.status, data };
  }

  return {
    request,
    signedIn: () => Boolean(cookie) && (!sessionStore || confirmed),
    session: () => session,
    canOpenSource: (url) => Boolean(cookie && sourceLinks.has(url)),
    async ask(model, content, { deadlineMs = 240_000, intervalMs = 1_400, webSearch = false } = {}) {
      if (!cookie) throw Error("Sign in to Kaia from Chat before asking for a file edit.");
      const startedIn = session;
      const queued = await request("POST", "/api/chat", {
        model, messages: [{ role: "user", content }], ...(webSearch && { webSearch }),
      });
      if (queued.status !== 202) throw Error(queued.data.error ?? "Kaia could not start the request.");
      const deadline = Date.now() + deadlineMs;
      while (Date.now() < deadline && startedIn === session) {
        const job = await request("GET", `/api/chat/${queued.data.id}`);
        if (startedIn !== session) break;
        if (job.status === 200) {
          if (job.data.state === "complete") return webSearch
            ? { answer: job.data.reply, search: job.data.search } : job.data.reply;
          if (job.data.state === "error") throw Error(job.data.error ?? "Kaia could not complete the request.");
        } else if (!retryable.has(job.status)) {
          throw Error(job.data.error ?? "Kaia could not read the reply.");
        }
        await delay(intervalMs);
      }
      throw Error(startedIn === session ? "Kaia did not reply in time." : "Sign in again before editing files.");
    },
  };
}
