import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { BlockList, isIP } from "node:net";

const maximumBytes = 25 * 1024 * 1024;
const nonPublic = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
]) nonPublic.addSubnet(network, prefix);

export function downloadUrl(value) {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port ||
      !url.hostname.includes(".") || isIP(url.hostname) || url.hostname.endsWith(".") ||
      /\.(?:localhost|local|internal|invalid|test|example|onion|home\.arpa)$/i.test(url.hostname)) {
    throw Error("Use a public HTTPS download link.");
  }
  url.hash = "";
  return url;
}

export async function fetchDownload(initialUrl) {
  let url = downloadUrl(initialUrl);
  const signal = AbortSignal.timeout(30_000);
  for (let redirects = 0; redirects <= 4; redirects++) {
    const addresses = await lookup(url.hostname, { family: 4, all: true });
    if (!addresses.length || addresses.some(({ address }) => nonPublic.check(address))) {
      throw Error("The download address is outside the public internet.");
    }
    const [address] = addresses;
    const response = await new Promise((resolve, reject) => {
      const request = get(url, {
        agent: false, signal, headers: { "Accept-Encoding": "identity" },
        lookup(_hostname, options, callback) {
          if (options.all) callback(null, [address]);
          else callback(null, address.address, address.family);
        },
      }, resolve);
      request.on("error", reject);
    });
    if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
      response.destroy();
      url = downloadUrl(new URL(response.headers.location, url).href);
      continue;
    }
    if (response.statusCode !== 200 || Number(response.headers["content-length"]) > maximumBytes) {
      response.destroy();
      if (response.statusCode !== 200) throw Error(`The download returned HTTP ${response.statusCode}.`);
      throw Error("The download exceeds 25 MB.");
    }
    let total = 0;
    const chunks = [];
    for await (const chunk of response) {
      total += chunk.length;
      if (total > maximumBytes) throw Error("The download exceeds 25 MB.");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }
  throw Error("The download redirected too many times.");
}
