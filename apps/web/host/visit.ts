/**
 * Counting page loads of the hosted page (ADR-032). This runs on Cloudflare Pages, in front of "/"
 * only; the page itself is unchanged and still sends nothing.
 *
 * One data point per page load, written to Workers Analytics Engine. It records what kind of
 * client asked (a person's browser, a bot, or unknown), the host name of the referring site, the
 * country Cloudflare already resolves, and a browser family and device class. It records no IP
 * address, no full user agent, no cookie and no address beyond the referring host name. The part
 * after "#" (where a shared search travels) never reaches a server at all.
 */

/** The Analytics Engine binding, as far as this file uses it. */
export interface Dataset {
  writeDataPoint(point: { indexes: string[]; blobs: string[]; doubles: number[] }): void;
}

/** What one page load is reduced to before it is written. */
export interface Visit {
  /** `person`: a browser navigating to the page; `bot`: a client that names itself as one; else `unknown`. */
  kind: 'person' | 'bot' | 'unknown';
  /** Host name of the referring site; `self` for a link from this site; empty when none was sent. */
  referrer: string;
  /** Two-letter country code from Cloudflare, or empty. */
  country: string;
  browser: 'chrome' | 'edge' | 'firefox' | 'safari' | 'other';
  device: 'mobile' | 'desktop';
  /** For a bot, the word it named itself by (lower case, at most 32 characters); otherwise empty. */
  agent: string;
}

/** Clients that identify themselves as automated. The first matching word names the bot. */
const BOT =
  /\b([\w-]*(?:bot|crawl(?:er)?|spider|slurp|archiver|scanner|monitor|checker|preview|fetcher)[\w-]*|headless\w*|lighthouse|curl|wget|python[\w-]*|go-http-client|okhttp|java|node-fetch|undici|axios|scrapy|libwww[\w-]*|httpx|aiohttp|ruby|php|facebookexternalhit|embedly)\b/i;

/** Reduces a request to a Visit, or undefined when it is not a page load (assets, prefetches, other methods). */
export function describeVisit(request: Request, country?: string): Visit | undefined {
  if (request.method !== 'GET') return undefined;
  const h = request.headers;
  // A speculative load is not a visit; the real navigation that may follow is counted.
  if (/prefetch|prerender/i.test(h.get('sec-purpose') ?? h.get('purpose') ?? '')) return undefined;
  const mode = h.get('sec-fetch-mode');
  // The service worker's own precache request for "./" is not a page load.
  if (mode !== null && mode !== 'navigate') return undefined;

  const ua = h.get('user-agent') ?? '';
  const bot = BOT.exec(ua);
  const navigating = mode === 'navigate' && h.get('sec-fetch-dest') === 'document';
  const kind: Visit['kind'] = bot ? 'bot' : navigating && /^Mozilla\/5\.0 /.test(ua) && h.has('accept-language') ? 'person' : 'unknown';

  return {
    kind,
    referrer: referrerHost(h.get('referer'), new URL(request.url).hostname),
    country: /^[A-Z]{2}$/.test(country ?? '') ? (country as string) : '',
    browser: browserFamily(ua),
    device: /Mobi|Android|iPhone|iPad/.test(ua) ? 'mobile' : 'desktop',
    agent: bot ? (bot[1] ?? '').toLowerCase().slice(0, 32) : '',
  };
}

function referrerHost(referer: string | null, own: string): string {
  if (!referer) return '';
  try {
    const host = new URL(referer).hostname.toLowerCase();
    if (host === own) return 'self';
    return /^[a-z0-9.-]{1,253}$/.test(host) ? host : '';
  } catch {
    return '';
  }
}

function browserFamily(ua: string): Visit['browser'] {
  if (/\bEdg(?:e|A|iOS)?\//.test(ua)) return 'edge';
  if (/\b(?:Firefox|FxiOS)\//.test(ua)) return 'firefox';
  if (/\b(?:Chrome|CriOS|Chromium)\//.test(ua)) return 'chrome';
  if (/\bVersion\/[\d.]+.*Safari\//.test(ua)) return 'safari';
  return 'other';
}

/** Writes one data point for a page load. Never throws: counting must not break the page. */
export function countVisit(dataset: Dataset | undefined, request: Request, country?: string): void {
  if (!dataset) return;
  try {
    const v = describeVisit(request, country);
    if (!v) return;
    dataset.writeDataPoint({
      indexes: [v.kind],
      blobs: [v.kind, v.referrer, v.country, v.browser, v.device, v.agent],
      doubles: [1],
    });
  } catch {
    // An unavailable dataset is not the visitor's problem.
  }
}

/**
 * Pages does not apply _headers to a response that passes through a Function, so the Function sets
 * the page's headers itself, from the same list _headers is made from.
 */
export function withHeaders(response: Response, headers: readonly (readonly [string, string])[]): Response {
  const out = new Response(response.body, response);
  for (const [name, value] of headers) out.headers.set(name, value);
  return out;
}
