/**
 * Cloudflare Pages Function for "/" only (a file named index answers the site root and nothing
 * else, so the app's other files are served without it). It counts the page load and passes the
 * page through unchanged, with the page's headers (ADR-032).
 */
import { PAGE_HEADERS } from '../../build/headers.ts';
import { countVisit, type Dataset, withHeaders } from '../visit.ts';

interface Context {
  request: Request & { cf?: { country?: string } };
  env: { VISITS?: Dataset };
  next(): Promise<Response>;
}

export async function onRequest(context: Context): Promise<Response> {
  countVisit(context.env.VISITS, context.request, context.request.cf?.country);
  return withHeaders(await context.next(), PAGE_HEADERS);
}
