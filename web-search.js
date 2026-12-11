const endpoint = "https://api.tavily.com/search";
const maximumSources = 6;

export function searchQuery(value) {
  if (typeof value !== "string") return "";
  const query = value.replace(/\s+/gu, " ").trim();
  return query.length <= 300 && !/[\u0000-\u001f\u007f]/u.test(query) ? query : "";
}

export function asksAboutWebSearch(value) {
  return /^(?:can|could|do|does) (?:you|kaia) (?:do |perform |run |use |make |access )?(?:(?:the )?(?:web|internet|online)(?: searches?| search| browsing)?|(?:browse|search) (?:the )?(?:web|internet|online))(?: (?:now|yet|here|in this chat|today))*[?!.]*$/i.test(value.trim());
}

export function explicitWebQuery(value) {
  const match = /^(?:(?:please|can you|could you|would you)\s+)*(?:search|look up|look)\s+(?:on\s+)?(?:the\s+)?(?:web|internet|online)\s+(?:for\s+|about\s+)?(.+)$/is.exec(value.trim());
  if (!match) return "";
  const subject = match[1].replace(/(?:[.,;]\s*|\s+and\s+)(?:please\s+)?(?:cite|link|include|show|provide)\s+(?:me\s+)?(?:the\s+)?(?:official\s+|clickable\s+)?(?:sources?|citations?|links?).*$/i, "");
  if (/(?:[a-z]:[\\/]|\\\\|(?:^|\s)(?:~\/|\.{1,2}\/|\/(?:home|etc|users)\/)|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:api key|access token|password)\s*[:=]|\bmy\s+(?:private|internal|local|files?|project|workspace|computer|pc)\b)/i.test(subject)) return "";
  return /^(?:again|it|this|that)[?!.]*$/i.test(subject) ? "" : searchQuery(subject);
}

export function createWebSearch(apiKey, fetcher = fetch) {
  const key = apiKey?.trim();
  if (!key) return null;
  return async (query) => {
    try {
      const response = await fetcher(new URL(endpoint), {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          query, search_depth: "basic", max_results: maximumSources, auto_parameters: false,
          include_answer: false, include_raw_content: false,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(6_000),
      });
      if (!response.ok) {
        console.warn(`Tavily search returned HTTP ${response.status}.`);
        return { status: "unavailable", sources: [] };
      }
      const data = await response.json();
      const results = data?.results;
      if (!Array.isArray(results)) {
        console.warn("Tavily search returned an invalid response.");
        return { status: "unavailable", sources: [] };
      }
      const sources = [];
      const seen = new Set();
      for (const entry of results) {
        const link = typeof entry?.url === "string" && entry.url.length <= 2_048 && URL.parse(entry.url);
        if (!link || !["https:", "http:"].includes(link.protocol) || link.username || link.password || seen.has(link.href)) continue;
        const text = typeof entry.content === "string" ? entry.content.trim().slice(0, 700) : "";
        if (!text) continue;
        const title = typeof entry.title === "string" && entry.title.trim().slice(0, 160) || link.hostname;
        sources.push({ id: sources.length + 1, url: link.href, title, text });
        seen.add(link.href);
        if (sources.length === maximumSources) break;
      }
      return { status: sources.length ? "complete" : "empty", sources };
    } catch (error) {
      console.warn(error?.name === "TimeoutError" ? "Tavily search timed out." : "Kaia could not reach Tavily search.");
      return { status: "unavailable", sources: [] };
    }
  };
}
