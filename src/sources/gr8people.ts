import { z } from 'zod';
import { NEW_GRAD_ROLE, STUDENT_ROLE } from '../classification.js';
import { config } from '../config.js';
import { extractText } from '../enrichment.js';
import { fetchWithPolicy, HttpResponseError } from '../http.js';
import { log } from '../logger.js';
import type { RawJob } from '../types.js';

export interface Gr8PeopleBoard { type: 'gr8people'; host: string; company: string }

const place = z.object({
  address: z.object({
    addressLocality: z.string().nullish(),
    addressRegion: z.string().nullish(),
    addressCountry: z.string().nullish()
  })
});
const posting = z.object({
  '@type': z.literal('JobPosting'),
  title: z.string().trim().min(1),
  description: z.string().nullish(),
  datePosted: z.string().nullish(),
  validThrough: z.string().nullish(),
  jobLocation: z.union([place, z.array(place)]).nullish()
});

function postingLinks(xml: string, origin: string): Array<[string, string]> {
  if (!/<urlset(?:\s|>)/i.test(xml)) throw new Error('expected a GR8 People sitemap URL set');
  const links = new Map<string, string>();
  for (const [, address] of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) {
    if (!address || !URL.canParse(address)) continue;
    const url = new URL(address);
    const match = /^\/jobs\/(\d+)\/([^/]+)\/?$/.exec(url.pathname);
    if (url.origin !== origin || !match) continue;
    const [, id, slug] = match;
    const title = (slug ?? '').replace(/-/g, ' ');
    if (!id || links.has(id) || (!STUDENT_ROLE.test(title) && !NEW_GRAD_ROLE.test(title))) continue;
    links.set(id, new URL(url.pathname, origin).href);
  }
  return [...links.entries()];
}

function readPosting(html: string, board: Gr8PeopleBoard, sourceName: string, id: string, url: string, now: string): RawJob | undefined {
  for (const [, json] of html.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const result = posting.safeParse(JSON.parse(json ?? 'null'));
    if (!result.success) continue;
    const job = result.data;
    const expires = job.validThrough;
    if (expires && Date.parse(expires.length === 10 ? expires + 'T23:59:59.999Z' : expires) < Date.parse(now)) return undefined;
    const locations = Array.isArray(job.jobLocation) ? job.jobLocation : job.jobLocation ? [job.jobLocation] : [];
    const location = locations.map(({ address }) =>
      [address.addressLocality, address.addressRegion, address.addressCountry].filter(Boolean).join(', ')
    ).filter(Boolean).join(' / ');
    return {
      sourceName, sourceJobId: id, company: board.company, title: job.title,
      location: location || undefined, description: job.description ? extractText(job.description) : undefined,
      postedAt: job.datePosted && Number.isFinite(Date.parse(job.datePosted)) ? job.datePosted : undefined,
      sourceUrl: url, scrapedAt: now
    };
  }
  throw new Error('missing GR8 People JobPosting metadata');
}

export async function collectGr8People(board: Gr8PeopleBoard, sourceName: string, now: string): Promise<RawJob[]> {
  const origin = new URL(board.host).origin;
  const fetchText = async (url: string): Promise<string> => {
    const response = await fetchWithPolicy(url, { sourceName, timeoutMs: config.SOURCE_TIMEOUT_MS, retries: config.SOURCE_RETRIES });
    return response.text();
  };
  // The search page loads jobs client-side. The public sitemap lists their
  // canonical URLs, and only early-career slugs need a detail request.
  const sitemap = await fetchText(origin + '/sitemap.xml');
  const links = postingLinks(sitemap, origin).slice(0, config.ATS_MAX_RESULTS_PER_SOURCE);
  const jobs: RawJob[] = [];
  let failed = 0;
  for (let offset = 0; offset < links.length; offset += 4) {
    await Promise.all(links.slice(offset, offset + 4).map(async ([id, url]) => {
      try {
        const job = readPosting(await fetchText(url), board, sourceName, id, url, now);
        if (job) jobs.push(job);
      } catch (error) {
        if (error instanceof HttpResponseError && (error.status === 404 || error.status === 410)) return;
        failed += 1;
        log('warn', 'gr8people_detail_failed', { source: sourceName, url, error: String(error) });
      }
    }));
  }
  if (links.length && failed === links.length) throw new Error('all GR8 People posting details failed');
  return jobs;
}
