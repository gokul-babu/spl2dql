import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CSP, headersFile, PAGE_HEADERS } from '../build/headers.ts';
import { onRequest } from '../host/functions/index.ts';
import { countVisit, type Dataset, describeVisit } from '../host/visit.ts';

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const SAFARI_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0';
const EDGE = `${CHROME} Edg/143.0.0.0`;
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

const NAVIGATE = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'accept-language': 'en-GB,en;q=0.9' };

function page(headers: Record<string, string>, init: { url?: string; method?: string } = {}): Request {
  return new Request(init.url ?? 'https://spl2dql.pages.dev/', { method: init.method ?? 'GET', headers });
}

describe('describeVisit (ADR-032)', () => {
  it('counts a browser navigating to the page as a person, with only coarse fields', () => {
    const v = describeVisit(page({ ...NAVIGATE, 'user-agent': CHROME, referer: 'https://www.linkedin.com/feed/some/private/path?x=1' }), 'DE');
    expect(v).toEqual({ kind: 'person', referrer: 'www.linkedin.com', country: 'DE', browser: 'chrome', device: 'desktop', agent: '' });
  });

  it('names browser families and devices', () => {
    expect(describeVisit(page({ ...NAVIGATE, 'user-agent': SAFARI_IOS }))).toMatchObject({ browser: 'safari', device: 'mobile', kind: 'person' });
    expect(describeVisit(page({ ...NAVIGATE, 'user-agent': FIREFOX }))).toMatchObject({ browser: 'firefox' });
    expect(describeVisit(page({ ...NAVIGATE, 'user-agent': EDGE }))).toMatchObject({ browser: 'edge' });
  });

  it('marks clients that name themselves as bots, with the word they use', () => {
    expect(describeVisit(page({ 'user-agent': GOOGLEBOT }))).toMatchObject({ kind: 'bot', agent: 'googlebot' });
    expect(describeVisit(page({ 'user-agent': 'curl/8.7.1' }))).toMatchObject({ kind: 'bot', agent: 'curl' });
    expect(describeVisit(page({ ...NAVIGATE, 'user-agent': `${CHROME.replace('Chrome/', 'HeadlessChrome/')}` }))).toMatchObject({ kind: 'bot' });
    expect(describeVisit(page({ 'user-agent': 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)' }))).toMatchObject({ kind: 'bot' });
  });

  it('calls a browser-like client that does not navigate like a browser unknown', () => {
    expect(describeVisit(page({ 'user-agent': CHROME }))).toMatchObject({ kind: 'unknown' });
    expect(describeVisit(page({ 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'user-agent': CHROME }))).toMatchObject({ kind: 'unknown' });
  });

  it('does not count prefetches, the service worker precache, or other methods', () => {
    expect(describeVisit(page({ ...NAVIGATE, 'user-agent': CHROME, 'sec-purpose': 'prefetch;prerender' }))).toBeUndefined();
    expect(describeVisit(page({ 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', 'user-agent': CHROME }))).toBeUndefined();
    expect(describeVisit(page({ ...NAVIGATE, 'user-agent': CHROME }, { method: 'HEAD' }))).toBeUndefined();
  });

  it('keeps only the referring host, says self for its own links, and drops anything malformed', () => {
    const ref = (referer: string) => describeVisit(page({ ...NAVIGATE, 'user-agent': CHROME, referer }))?.referrer;
    expect(ref('https://spl2dql.pages.dev/#q=abc')).toBe('self');
    expect(ref('https://github.com/gokul-babu/spl2dql')).toBe('github.com');
    expect(ref('not a url')).toBe('');
    expect(describeVisit(page({ ...NAVIGATE, 'user-agent': CHROME }))?.referrer).toBe('');
  });

  it('accepts only a two-letter country code', () => {
    expect(describeVisit(page({ ...NAVIGATE, 'user-agent': CHROME }), 'T1')?.country).toBe('');
    expect(describeVisit(page({ ...NAVIGATE, 'user-agent': CHROME }), 'IN')?.country).toBe('IN');
  });

  it('never stores the user agent, the address or the IP', () => {
    const points: unknown[] = [];
    const dataset: Dataset = { writeDataPoint: (p) => points.push(p) };
    countVisit(
      dataset,
      page({ ...NAVIGATE, 'user-agent': CHROME, 'cf-connecting-ip': '203.0.113.7', referer: 'https://intranet.example.com/wiki/secret' }),
      'GB',
    );
    const text = JSON.stringify(points);
    expect(points).toHaveLength(1);
    expect(text).not.toContain('203.0.113.7');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('Macintosh');
  });
});

describe('countVisit', () => {
  it('does nothing without a dataset and never throws when writing fails', () => {
    expect(() => countVisit(undefined, page({ ...NAVIGATE, 'user-agent': CHROME }))).not.toThrow();
    const broken: Dataset = {
      writeDataPoint: () => {
        throw new Error('quota');
      },
    };
    expect(() => countVisit(broken, page({ ...NAVIGATE, 'user-agent': CHROME }))).not.toThrow();
  });
});

describe('the Pages Function for "/"', () => {
  it('passes the page through with every page header set, replacing any the host sent', async () => {
    const points: unknown[] = [];
    const res = await onRequest({
      request: page({ ...NAVIGATE, 'user-agent': CHROME }),
      env: { VISITS: { writeDataPoint: (p) => points.push(p) } },
      next: async () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html', 'Content-Security-Policy': 'default-src *' } }),
    });
    expect(await res.text()).toBe('<!doctype html>');
    expect(res.headers.get('content-type')).toBe('text/html');
    for (const [name, value] of PAGE_HEADERS) expect(res.headers.get(name), name).toBe(value);
    expect(res.headers.get('Content-Security-Policy')).toContain("connect-src 'none'");
    expect(points).toHaveLength(1);
  });

  it('answers only the site root and makes no request of its own', () => {
    const fn = readFileSync(new URL('../host/functions/index.ts', import.meta.url), 'utf8');
    const visit = readFileSync(new URL('../host/visit.ts', import.meta.url), 'utf8');
    for (const text of [fn, visit]) expect(text).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|connect\s*\(/);
  });

  it('sends the same page headers as _headers', () => {
    const rootRule = headersFile().split('\n/assets/*')[0] ?? '';
    for (const [name, value] of PAGE_HEADERS) expect(rootRule).toContain(`  ${name}: ${value}`);
    expect(PAGE_HEADERS[0]?.[1]).toBe(`${CSP}; frame-ancestors 'none'`);
  });
});
