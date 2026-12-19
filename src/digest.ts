import { activeProfile } from './config.js';
import { INVESTING_CATEGORIES, isInIndiaTarget, isInUae } from './classification.js';
import { applyLinkRank } from './normalization.js';
import type { DigestJob, SourceResult } from './types.js';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

// A list that dates its rows by the day writes midnight UTC, and rendering that
// in Pacific time moves it to 5pm the previous day: every intern-list role was
// reported as posted a day before it was. A source that dates to the second
// (Greenhouse, Lever, Ashby) is worth the clock time, so the two are formatted
// differently and only the second one is converted.
const DAY_ONLY = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
const DAY_AND_TIME = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function formatMoment(iso: string): string | undefined {
  const parsed = Date.parse(iso);
  // Workday reports "Posted 30+ Days Ago" and the pipeline used to carry that
  // string through to here, where it rendered as "Invalid Date". A value this
  // cannot read is not a date and must not be presented as one.
  if (Number.isNaN(parsed)) return undefined;
  return /T00:00:00(?:\.000)?Z$/.test(iso) ? DAY_ONLY.format(parsed) : DAY_AND_TIME.format(parsed);
}

/**
 * The day a row is dated, as the reader sees it, expressed as a number that
 * sorts.
 *
 * Absolute time was the wrong thing to sort on, because the two kinds of value
 * are printed in different zones. A list that dates by the day writes midnight
 * UTC and is printed in UTC; a board that dates to the second is printed in
 * Pacific. So a row printed "Aug 20, 10:39 PM" is genuinely later than one
 * printed "Aug 21", and sorting on the instant put them in that order, which
 * reads as broken to anyone looking at the dates on the page. Sorting on the
 * printed day makes the order agree with what is printed.
 */
const PACIFIC_YMD = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
const UTC_YMD = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });

export function postedDayKey(job: Pick<DigestJob, 'postedAt' | 'firstSeenAt'>): number {
  const iso = job.postedAt ?? job.firstSeenAt ?? '';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return 0;
  const printed = (/T00:00:00(?:\.000)?Z$/.test(iso) ? UTC_YMD : PACIFIC_YMD).format(parsed);
  return Number(printed.replace(/-/g, ''));
}

export function postedLabel(job: Pick<DigestJob, 'postedAt' | 'firstSeenAt'>): string {
  const posted = job.postedAt ? formatMoment(job.postedAt) : undefined;
  if (posted) return posted;
  const seen = job.firstSeenAt ? formatMoment(job.firstSeenAt) : undefined;
  // Said plainly, because the two are not the same claim: the employer did not
  // date this posting, and what is being reported is when this pipeline first
  // saw it.
  return seen ? `Not stated by the source, first seen ${seen}` : 'Not stated by the source, first seen today';
}

// Both links point at the same page on every ATS board, where the posting and
// its application form are one URL. Rendering that twice as "Source" and
// "Direct application" is what made the digest look like it carried two links
// per role and one of them broken.
function applyLinks(job: DigestJob): Array<{ label: string; url: string }> {
  const apply = job.directApplyUrl ?? job.sourceUrl;
  // Named for where it goes. A row whose only link is a write-up of the role
  // was labelled "Apply" like every other, so the reader learned it was not an
  // application form by clicking it. Link resolution finds a real posting for
  // some of these; the ones it cannot find say so instead of pretending.
  const links = [{ label: applyLinkRank(apply) === 1 ? 'View listing' : 'Apply', url: apply }];
  if (job.sourceUrl && job.sourceUrl !== apply) links.push({ label: 'Listing', url: job.sourceUrl });
  return links;
}

function roleHtml(job: DigestJob): string {
  const skills = job.requiredSkills.length ? job.requiredSkills.join(', ') : 'Not stated';
  const links = applyLinks(job).map(link => `<a href="${escapeHtml(link.url)}">${link.label}</a>`).join(' · ');
  return `<li style="margin-bottom:18px"><strong>${escapeHtml(job.company)} - ${escapeHtml(job.title)}</strong><br>
    ${escapeHtml(job.cycle)} · ${escapeHtml(job.location ?? 'Unspecified')} · ${escapeHtml(job.category)} · score ${job.score}<br>
    Posted: ${escapeHtml(postedLabel(job))} · Source: ${escapeHtml(job.sourceName)}<br>
    Sponsorship: <strong>${job.sponsorshipStatus}</strong> - ${escapeHtml(job.sponsorshipEvidence)}<br>
      ${activeProfile === 'technical' ? `Claim graduation: ${escapeHtml(graduationLabel(job))} · ` : ''}ref ${escapeHtml((job.id ?? '').slice(0, 8))}<br>
    ${links}<br>
    ${escapeHtml(job.summary)}<br><em>Required skills:</em> ${escapeHtml(skills)}</li>`;
}

// The date to put on this application's resume, which is Laksh's call and so
// only on his digest: the other readers each have one graduation date.
// June 2028 is the default and
// needs no explanation; the other two are choices worth stating a reason for,
// since the reader is the one deciding whether to take them.
function graduationLabel(job: DigestJob): string {
  switch (job.graduationClaim) {
    case 'JUNE_2027': return 'June 2027, the only date that opens the class of 2027';
    case 'DECEMBER_2027': return 'December 2027, which is the graduation window this posting names';
    default: return 'June 2028';
  }
}

function roleText(job: DigestJob): string {
  return [
    `${job.company} - ${job.title}`,
    `${job.cycle} | ${job.location ?? 'Unspecified'} | ${job.category} | score ${job.score}`,
    `Posted: ${postedLabel(job)} | Source: ${job.sourceName}`,
    `Sponsorship: ${job.sponsorshipStatus} - ${job.sponsorshipEvidence}`,
      `${activeProfile === 'technical' ? `Claim graduation: ${graduationLabel(job)} | ` : ''}ref ${(job.id ?? '').slice(0, 8)}`,
    ...applyLinks(job).map(link => `${link.label}: ${link.url}`),
    `Summary: ${job.summary}`,
    `Required skills: ${job.requiredSkills.join(', ') || 'Not stated'}`
  ].join('\n');
}

/**
 * How each digest is divided, and in what order its rows are read.
 *
 * The technical digest is sorted by score and split by sponsorship, because its
 * reader wants the best match first and the sponsorship answer is what decides
 * whether a role is worth an application at all.
 *
 * The finance digest is split by market first, Dubai and the UAE ahead of the
 * US, because its reader is applying for new-grad roles in Dubai first. Within
 * the US half it is sorted newest first and split by what the job actually
 * is, in the three sections its reader asked for: the roles that invest money
 * or research what to invest in, the plain finance roles kept separately so the
 * corporate-finance tail can never dilute the first section, and last the roles
 * that state a sponsorship or citizenship requirement, carried only so that
 * nothing found is silently dropped.
 */
function inUae(job: DigestJob): boolean {
  return isInUae(job.location ?? '', `${job.title} ${job.directApplyUrl ?? job.sourceUrl ?? ''}`);
}

function inIndia(job: DigestJob): boolean {
  return isInIndiaTarget(job.location ?? '', `${job.title} ${job.directApplyUrl ?? job.sourceUrl ?? ''}`);
}

/**
 * The business digest, US first and India second, which is the order its
 * reader listed them in. The US half is split by the role families she named,
 * so a run heavy in one family cannot bury the others. Postings that say they
 * will not sponsor never reach here: she asked for them to be left out.
 */
function businessSections(sorted: DigestJob[]): Array<[string, DigestJob[]]> {
  const us = sorted.filter(job => !inIndia(job));
  const of = (...categories: string[]) => us.filter(job => categories.includes(job.category));
  return [
    ['US: Consulting', of('Consulting')],
    ['US: Strategy and operations', of('Strategy/Ops')],
    ['US: Corporate finance and FP&A', of('Corp Fin')],
    ['US: Wealth management and private banking', of('AM/WM')],
    ['US: Business analyst', of('Business Analyst')],
    ['US: Client services', of('Client Services')],
    ['India: Mumbai, Delhi NCR and Bengaluru', sorted.filter(inIndia)]
  ];
}

function sectionsFor(sorted: DigestJob[]): Array<[string, DigestJob[]]> {
  if (activeProfile === 'business') return businessSections(sorted);
  if (activeProfile !== 'finance') {
    return [
      ['Strong Summer 2027 matches', sorted.filter(job => job.cycle === 'Summer 2027' && job.sponsorshipStatus === 'SUPPORTED')],
      ['Other target-cycle matches', sorted.filter(job => job.cycle !== 'Summer 2027' && job.sponsorshipStatus === 'SUPPORTED')],
      ['Sponsorship unclear', sorted.filter(job => job.sponsorshipStatus === 'UNKNOWN')],
      // Last, and labelled for what it is. The posting says no; employers do
      // depart from that boilerplate, and the evidence line on each row is there
      // so the call can be made without opening the posting.
      ['Says no sponsorship, decide for yourself', sorted.filter(job => job.sponsorshipStatus === 'UNSUPPORTED')]
    ];
  }
  // Dubai first, then the US, because that is the order the reader is applying
  // in. Dubai carries permanent full-time roles only, and the Emiratisation
  // programmes go last for the same reason the US citizenship roles do: listed
  // so nothing found is silently dropped.
  const dubai = sorted.filter(inUae);
  const dubaiOpen = dubai.filter(job => job.sponsorshipStatus !== 'UNSUPPORTED');
  const open = sorted.filter(job => !inUae(job) && job.sponsorshipStatus !== 'UNSUPPORTED');
  return [
    ['Dubai and UAE: full-time entry-level roles', dubaiOpen],
    ['Dubai and UAE: UAE nationals only (listed so nothing is missed)', dubai.filter(job => job.sponsorshipStatus === 'UNSUPPORTED')],
    ['US: Investing', open.filter(job => INVESTING_CATEGORIES.has(job.category))],
    // Named for what it holds rather than for what it is not. These are the
    // corporate-finance roles: a finance internship, an FP&A or treasury
    // internship, a financial analyst programme at an employer whose business is
    // not investing. They are kept apart from the investing rows on purpose, so
    // that the tail can never dilute the section above it.
    ['US: Corporate finance', open.filter(job => !INVESTING_CATEGORIES.has(job.category))],
    ['US: Sponsorship or citizenship required (listed so nothing is missed)', sorted.filter(job => !inUae(job) && job.sponsorshipStatus === 'UNSUPPORTED')]
  ];
}

/**
 * Which roles matter most, in one place, because two things ask the question.
 *
 * The digest asks it to order the rows it prints. The cap in the pipeline asks
 * it to decide which roles are printed at all, and a run now finds around 800
 * eligible roles against a cap of 100. Answering it differently in the two
 * places is what made "newest first" cosmetic: the cap kept the 100
 * highest-scoring roles and the email then sorted those by date, so a role
 * posted this morning was dropped in favour of a better-scoring one from three
 * weeks ago and never appeared at all.
 *
 * Newest first for finance, which is what its reader asked for. Score still
 * breaks ties, so roles posted on the same day are ordered by how well they
 * match. The technical digest is unchanged and still leads with its best match.
 */
export function digestOrder(a: DigestJob, b: DigestJob): number {
  if (activeProfile === 'business') {
    // US ahead of India, then newest first, as the finance digest orders its
    // two markets.
    return Number(inIndia(a)) - Number(inIndia(b)) || postedDayKey(b) - postedDayKey(a) || b.score - a.score || a.company.localeCompare(b.company);
  }
  if (activeProfile === 'finance') {
    // Same printed day, then best match first: within a day the clock time is
    // not shown, so ordering by it would be invisible and arbitrary.
    // Dubai ahead of the US, so the cap and the enrichment budget reach the
    // market the reader is applying to first.
    return Number(inUae(b)) - Number(inUae(a)) || postedDayKey(b) - postedDayKey(a) || b.score - a.score || a.company.localeCompare(b.company);
  }
  return b.score - a.score || a.company.localeCompare(b.company);
}

function sortForDigest(jobs: DigestJob[]): DigestJob[] {
  return [...jobs].sort(digestOrder);
}

export interface ProgramChange { company: string; label: string; url: string }

export function buildDigest(jobs: DigestJob[], sourceRuns: SourceResult[], timestamp = new Date(), programChanges: ProgramChange[] = []): { subject: string; html: string; text: string } {
  const sorted = sortForDigest(jobs);
  const sections = sectionsFor(sorted);
  // FAILED and DEGRADED only. SKIPPED was in here too, so every board waiting
  // for its six-hour cadence, and every credentialed source deliberately turned
  // off, was reported to the reader under "Source failures or degraded
  // coverage". Four Greenhouse boards saying "not due: runs every 6h" is the
  // scheduler working, and listing it as a failure teaches the reader to ignore
  // the section that exists to be read.
  const degraded = sourceRuns.filter(run => run.status === 'FAILED' || run.status === 'DEGRADED').map(run => `${run.sourceName}: ${run.error ?? run.status}`);
  const displayTime = timestamp.toLocaleString('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' });
  // A change with no new roles still deserves its own subject: an email titled
  // "0 roles" reads as noise and gets ignored, which defeats the point of
  // watching for an announcement weeks before the requisition exists.
  const dubaiCount = activeProfile === 'finance' ? jobs.filter(inUae).length : 0;
  const indiaCount = activeProfile === 'business' ? jobs.filter(inIndia).length : 0;
  const subject = jobs.length
    ? activeProfile === 'business'
      ? `New business roles: ${jobs.length - indiaCount} US, ${indiaCount} India, ${displayTime}`
      : activeProfile === 'finance'
      ? `New finance roles: ${dubaiCount} Dubai, ${jobs.length - dubaiCount} US, ${displayTime}`
      : `New technical internships: ${jobs.length} roles, ${displayTime}`
    : `Program page updates: ${programChanges.length} changed, ${displayTime}`;
  const htmlSections = sections.filter(([, items]) => items.length).map(([name, items]) => `<h2>${name}</h2><ol>${items.map(roleHtml).join('')}</ol>`).join('');
  const changeHtml = programChanges.length
    ? `<h2>Program page updates</h2><ul>${programChanges.map(change => `<li><a href="${escapeHtml(change.url)}">${escapeHtml(change.company)}</a>${change.label ? ` - ${escapeHtml(change.label)}` : ''}</li>`).join('')}</ul>`
    : '';
  const failureHtml = degraded.length ? `<h2>Source failures or degraded coverage</h2><ul>${degraded.map(value => `<li>${escapeHtml(value)}</li>`).join('')}</ul>` : '';
  const textSections = sections.filter(([, items]) => items.length).map(([name, items]) => `${name}\n${'='.repeat(name.length)}\n\n${items.map(roleText).join('\n\n')}`).join('\n\n');
  const changeText = programChanges.length
    ? `\n\nProgram page updates\n${programChanges.map(change => `- ${change.company}${change.label ? ` (${change.label})` : ''}: ${change.url}`).join('\n')}`
    : '';
  const failureText = degraded.length ? `\n\nSource failures or degraded coverage\n${degraded.map(value => `- ${value}`).join('\n')}` : '';
  const ledgerNote = activeProfile !== 'technical' ? '' : ' Notion was read for applied exclusions and was not modified.';
  return {
    subject,
    html: `<main><p>${jobs.length} genuinely new eligible role${jobs.length === 1 ? '' : 's'} found.${ledgerNote}</p>${htmlSections}${changeHtml}${failureHtml}</main>`,
    text: `${jobs.length} genuinely new eligible role(s) found.${ledgerNote}\n\n${textSections}${changeText}${failureText}`
  };
}
