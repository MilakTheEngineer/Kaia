const endpoint = "https://api.tavily.com/search";
const maximumSources = 6;

export function searchQuery(value) {
  if (typeof value !== "string") return "";
  const query = value.replace(/\s+/gu, " ").trim();
  return query.length <= 300 && !/[\u0000-\u001f\u007f]/u.test(query) ? query : "";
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
      if (!response.ok) throw new Error("Search provider rejected the request.");
      const data = await response.json();
      const results = data?.results;
      if (!Array.isArray(results)) throw new Error("Invalid search response.");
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
    } catch {
      return { status: "unavailable", sources: [] };
    }
  };
}
