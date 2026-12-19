import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyBusinessCategory, classifyBusinessEmployment, isInIndiaTarget, minimumYearsOfExperience, rolePolicies } from '../src/classification.js';
import { experienceGate, postedWithin } from '../src/pipeline.js';
import { belongsToProfile } from '../src/config.js';
import type { DigestJob, RawJob } from '../src/types.js';

// The business digest's reader: a Kellogg MiM graduating June 2027, on an F-1,
// after a full-time entry-level role in the US or in Mumbai, Delhi NCR or
// Bengaluru. The first block of titles is the list of roles she has already
// applied to, which is the clearest statement of what she wants more of.

describe('business role rules', () => {
  it('keeps the roles she has already applied to', () => {
    const cases: Array<[string, string, string]> = [
      ['Senior Business Analyst, Card Loss Forecast', 'Capital One', 'Business Analyst'],
      ['Senior Business Analyst - Enterprise Payments', 'Capital One', 'Business Analyst'],
      ['Entry Level Advisory Development Program, Full-Time Analyst', 'Accenture', 'Consulting'],
      ['Associate, Short Lead Time, Great Lakes', 'Boston Consulting Group', 'Consulting'],
      ['Private Bank - Program Banker Analyst', 'JPMorganChase', 'AM/WM'],
      ['Business Analysis Associate', 'JPMorganChase', 'Business Analyst'],
      ['TCIO Liquidity Controller Analyst', 'JPMorganChase', 'Corp Fin'],
      ['2027 | Americas | New York | Operations | New Analyst', 'Goldman Sachs', 'Business Analyst']
    ];
    for (const [title, company, category] of cases) {
      expect(classifyBusinessCategory(title, '', company), title).toMatchObject({ category, eligible: true });
      expect(classifyBusinessEmployment(title).eligible, title).toBe(true);
    }
  });

  it('keeps each family she named', () => {
    const cases: Array<[string, string]> = [
      ['Financial Analyst', 'Corp Fin'],
      ['FP&A Analyst - New Grad', 'Corp Fin'],
      ['Wealth Management Associate', 'AM/WM'],
      ['Associate Consultant', 'Consulting'],
      ['Management Consulting Analyst', 'Consulting'],
      ['Strategy Analyst', 'Strategy/Ops'],
      ['Analyst, Corporate Strategy', 'Strategy/Ops'],
      ['Business Operations Associate', 'Strategy/Ops'],
      ['Strategy & Operations Associate', 'Strategy/Ops'],
      ['Business Analyst', 'Business Analyst'],
      ['Client Service Analyst', 'Client Services'],
      ['Relationship Associate', 'Client Services']
    ];
    for (const [title, category] of cases) expect(classifyBusinessCategory(title), title).toMatchObject({ category, eligible: true });
  });

  it('drops what she did not ask for', () => {
    for (const title of ['Software Engineer, New Grad', 'Engagement Manager', 'Vice President, Strategy',
      'Director of Business Operations', 'Senior Manager, FP&A', 'Account Executive', 'Sales Representative',
      'Customer Service Associate', 'Staff Accountant', 'Tax Associate', 'Leasing Consultant', 'SAP Functional Consultant',
      'Social Media Strategist', 'Marketing Analyst', 'Data Scientist', 'Commercial Banking Analyst', 'Bank Teller',
      // Leaks the first live dry run found.
      'Security Operations Analyst II', 'Technical Operations Analyst, User Safety & Risk Operations', 'Business Analyst IT',
      'Staff Business System Analyst, FP&A', 'Finance Systems Analyst, Tax', 'Cost Accounting Financial Analyst',
      'Implementation Business Analyst', 'Fraud Strategy Associate', 'Workday Financials (Record to Report) Consultant',
      'Federal Associate Consultant - Salesforce', 'Consulting Associate, Geologist or Scientist']) {
      expect(classifyBusinessCategory(title), title).toMatchObject({ eligible: false });
    }
  });

  it('needs the firm to read a bare junior title as consulting', () => {
    expect(classifyBusinessCategory('Associate', '', 'McKinsey & Company')).toMatchObject({ category: 'Consulting', eligible: true });
    expect(classifyBusinessCategory('Associate', '', 'A Retailer')).toMatchObject({ eligible: false, reason: 'no_business_signal' });
  });
});

describe('who a business role is open to', () => {
  it('turns away internships: she wants a full-time seat', () => {
    for (const title of ['Business Analyst Intern', 'Summer Associate 2027', 'Strategy Internship', 'Co-op, Operations Analyst']) {
      expect(classifyBusinessEmployment(title), title).toMatchObject({ eligible: false, reason: 'internship' });
    }
  });

  it('turns away roles only open to past interns', () => {
    expect(classifyBusinessEmployment('Analyst', 'This opportunity is only open to former summer interns.')).toMatchObject({ eligible: false, reason: 'past_interns_only' });
    expect(classifyBusinessEmployment('Returning Summer Analyst - Full Time')).toMatchObject({ eligible: false });
    // A mention of return offers is not a restriction.
    expect(classifyBusinessEmployment('Business Analyst', 'Many of our interns receive return offers.').eligible).toBe(true);
  });

  it('reads experience as the smallest number a posting asks for', () => {
    expect(classifyBusinessEmployment('Financial Analyst', '2-4 years of experience in FP&A.').eligible).toBe(true);
    expect(classifyBusinessEmployment('Financial Analyst', 'Requires 3+ years of relevant experience.')).toMatchObject({ eligible: false });
    expect(classifyBusinessEmployment('Strategy Analyst', 'Minimum 5 years experience.')).toMatchObject({ eligible: false });
    expect(classifyBusinessEmployment('Financial Analyst', "3+ years' experience in corporate finance.")).toMatchObject({ eligible: false });
  });

  it('reads the experience a posting asks for in the ways postings write it', () => {
    expect(minimumYearsOfExperience('2 to 4 years of work experience, either in sales or banking')).toBe(2);
    expect(minimumYearsOfExperience("3+ years' experience in FP&A")).toBe(3);
    expect(minimumYearsOfExperience('5 or more years of FP&A, finance experience')).toBe(5);
    expect(minimumYearsOfExperience('2-4+ years of relevant experience')).toBe(2);
    expect(minimumYearsOfExperience('0-2 years of experience')).toBe(0);
    expect(minimumYearsOfExperience('Join a two-year rotational program.')).toBeUndefined();
    // The firm's age, not the ask: both came off postings she was sent.
    expect(minimumYearsOfExperience('The company has 75 years of investment experience. 2+ years of experience in M&A.')).toBe(2);
    expect(minimumYearsOfExperience('Built on 30 years of experience serving utilities.')).toBeUndefined();
  });

  it('sends nothing posted more than a week ago', () => {
    expect(rolePolicies.business.maxPostingAgeDays).toBe(7);
    expect(rolePolicies.technical.maxPostingAgeDays).toBeUndefined();
    const now = new Date('2026-12-19T12:00:00Z');
    expect(postedWithin('2026-12-13T00:00:00Z', 7, now)).toBe(true);
    expect(postedWithin('2026-12-11T00:00:00Z', 7, now)).toBe(false);
    expect(postedWithin(undefined, 7, now)).toBe(true);
  });

  it('holds a row back until its posting is read, then caps experience at two years', () => {
    const ceiling = rolePolicies.business.maxExperienceYears;
    expect(ceiling).toBe(2);
    expect(experienceGate(undefined, ceiling)).toBe('unread');
    // LinkedIn answered 429: not read, so it waits for a retry.
    expect(experienceGate({ httpOk: false }, ceiling)).toBe('unread');
    expect(experienceGate({ httpOk: true, minExperienceYears: 3 }, ceiling)).toBe('over_ceiling');
    expect(experienceGate({ httpOk: true, minExperienceYears: 2 }, ceiling)).toBe('pass');
    // Read, and no number stated: most entry-level postings never give one.
    expect(experienceGate({ httpOk: true }, ceiling)).toBe('pass');
    // The other digests have no ceiling and are unchanged.
    expect(rolePolicies.technical.maxExperienceYears).toBeUndefined();
    expect(experienceGate(undefined, rolePolicies.technical.maxExperienceYears)).toBe('pass');
  });

  it('turns away a class she cannot join and anything temporary', () => {
    expect(classifyBusinessEmployment('Analyst Program', 'For students graduating December 2026.')).toMatchObject({ eligible: false, reason: 'graduation_incompatible' });
    expect(classifyBusinessEmployment('Business Analyst (Contract)')).toMatchObject({ eligible: false, reason: 'not_permanent_full_time' });
    expect(classifyBusinessEmployment('Associate, Experienced Hire, United States')).toMatchObject({ eligible: false });
    expect(classifyBusinessEmployment('Payer Operations & Transformation Consultant, Experienced Associate')).toMatchObject({ eligible: false });
  });

  it('needs a positive sign of an entry point', () => {
    expect(classifyBusinessEmployment('Strategy & Operations', 'Join our growing team.').eligible).toBe(false);
    expect(classifyBusinessEmployment('Strategy & Operations', 'Ideal for recent graduates.').eligible).toBe(true);
    expect(classifyBusinessEmployment('2027 Analyst Program').eligible).toBe(true);
  });
});

describe('reading an Indian location', () => {
  it('keeps her three markets as postings write them', () => {
    for (const place of ['Mumbai, Maharashtra, India', 'Mumbai Metropolitan Region', 'Thane, Maharashtra, India', 'Navi Mumbai', 'Gurugram, Haryana, India', 'Noida, Uttar Pradesh, India', 'New Delhi, Delhi, India', 'Bengaluru, Karnataka, India', 'Bangalore']) {
      expect(isInIndiaTarget(place), place).toBe(true);
    }
  });

  it('leaves the rest of India, Indiana and the US alone', () => {
    for (const place of ['Hyderabad, Telangana, India', 'India', 'Indianapolis, IN', 'Fort Wayne, Indiana', 'New York, NY', 'Dubai, AE', 'Unspecified']) {
      expect(isInIndiaTarget(place), place).toBe(false);
    }
  });
});

describe('the pipeline under the business profile', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  const posting = (over: Partial<RawJob>): RawJob => ({
    sourceName: 'linkedin:business-strategy-analyst', sourceJobId: '1', company: 'A Company', title: 'Strategy Analyst',
    location: 'Chicago, IL', postedAt: '2026-12-15T00:00:00.000Z', sourceUrl: 'https://www.linkedin.com/jobs/view/1',
    directApplyUrl: 'https://www.linkedin.com/jobs/view/1', scrapedAt: '2026-12-18T00:00:00.000Z', ...over
  });

  async function classifyAsBusiness(raw: RawJob) {
    vi.resetModules();
    vi.stubEnv('JOB_PROFILE', 'business');
    vi.stubEnv('BUSINESS_EMAIL_TO', 'reader@example.edu');
    const { classifyRawJob } = await import('../src/pipeline.js');
    const { loadCompanyAliases, loadSponsorshipPatterns } = await import('../src/config.js');
    const { buildAliasMap } = await import('../src/normalization.js');
    return classifyRawJob(raw, { aliases: buildAliasMap(await loadCompanyAliases()), patterns: await loadSponsorshipPatterns(), priorities: new Map() });
  }

  it('keeps a US role that says nothing about sponsorship', async () => {
    const job = await classifyAsBusiness(posting({}));
    expect(job.rejectionReason).toBeUndefined();
    expect(job.category).toBe('Strategy/Ops');
  });

  it('drops a US role that says it will not sponsor, rather than listing it', async () => {
    const job = await classifyAsBusiness(posting({ description: 'We are unable to sponsor or take over sponsorship of an employment visa now or in the future.' }));
    expect(job.rejectionReason).toBe('says_no_sponsorship');
  });

  it('keeps her Indian markets and reads them without the US visa question', async () => {
    const job = await classifyAsBusiness(posting({ location: 'Gurugram, Haryana, India', description: 'We will not sponsor visas.' }));
    expect(job.rejectionReason).toBeUndefined();
    expect(job.sponsorshipStatus).toBe('SUPPORTED');
  });

  it('drops the rest of the world, Dubai included', async () => {
    for (const location of ['Hyderabad, Telangana, India', 'Pune/Pimpri-Chinchwad Area', 'Greater Kolkata Area', 'Dubai, Dubai, United Arab Emirates', 'London, England, United Kingdom']) {
      expect((await classifyAsBusiness(posting({ location }))).rejectionReason, location).toBe('outside_us');
    }
  });

  it('has its own recipient and refuses to share a database', async () => {
    vi.resetModules();
    vi.stubEnv('JOB_PROFILE', 'business');
    vi.stubEnv('BUSINESS_EMAIL_TO', 'reader@example.edu');
    vi.stubEnv('BUSINESS_DATABASE_URL', '');
    const { activeProfile, profileDatabaseConfigured, config } = await import('../src/config.js');
    expect(activeProfile).toBe('business');
    expect(profileDatabaseConfigured).toBe(false);
    expect(config.EMAIL_TO).toBe('reader@example.edu');
    vi.resetModules();
    vi.stubEnv('BUSINESS_EMAIL_TO', '');
    await expect(import('../src/config.js')).rejects.toThrow('BUSINESS_EMAIL_TO');
  });

  it('is its own policy: no sponsorship-unlikely section and no student-title requirement', () => {
    expect(rolePolicies.business).toMatchObject({ rejectNoSponsorship: true, requireStudentRole: false, requireCycle: false, requireGraduationFit: false });
  });
});

describe('business sources', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it('reads "both" as technical and finance only, and a list as every profile it names', () => {
    expect(belongsToProfile('both', 'finance')).toBe(true);
    expect(belongsToProfile('both', 'business')).toBe(false);
    expect(belongsToProfile(undefined, 'business')).toBe(false);
    expect(belongsToProfile(['both', 'business'], 'business')).toBe(true);
    expect(belongsToProfile(['both', 'business'], 'technical')).toBe(true);
    expect(belongsToProfile(['technical', 'business'], 'finance')).toBe(false);
  });

  it('fetches its own searches and boards and none of the others', async () => {
    vi.resetModules();
    vi.stubEnv('JOB_PROFILE', 'business');
    vi.stubEnv('BUSINESS_EMAIL_TO', 'reader@example.edu');
    const { loadLinkedInSources } = await import('../src/sources/linkedin.js');
    const { loadAtsSources } = await import('../src/sources/ats.js');
    const searches = (await loadLinkedInSources()).map(source => source.name);
    expect(searches.length).toBeGreaterThan(0);
    expect(searches.every(name => name.startsWith('linkedin:business-'))).toBe(true);
    expect(searches.some(name => name.startsWith('linkedin:business-india-'))).toBe(true);
    const boards = (await loadAtsSources()).map(source => source.name);
    expect(boards.some(name => /rogo/i.test(name))).toBe(true);
    expect(boards.some(name => /andurilindustries/i.test(name))).toBe(false);
  });
});

describe('the business digest', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  const role = (over: Partial<DigestJob>): DigestJob => ({
    sourceName: 'linkedin:business-strategy-analyst', title: 'Strategy Analyst', company: 'A Company',
    location: 'Chicago, IL', sourceUrl: 'https://example.test/listing', directApplyUrl: 'https://example.test/apply',
    scrapedAt: '2026-12-18T00:00:00.000Z', canonicalKey: `key-${over.title ?? ''}${over.company ?? ''}`,
    canonicalUrl: 'https://example.test/apply', normalizedCompany: 'a company', normalizedTitle: 'strategy analyst',
    normalizedLocation: 'chicago il', category: 'Strategy/Ops', cycle: 'Later compatible', sponsorshipStatus: 'UNKNOWN',
    sponsorshipEvidence: 'The posting does not state a policy.', graduationEligible: true, graduationEvidence: '',
    requiredSkills: [], score: 50, summary: 'A role.', ...over
  });

  it('puts the US first by family and India last, and counts both in the subject', async () => {
    vi.resetModules();
    vi.stubEnv('JOB_PROFILE', 'business');
    vi.stubEnv('BUSINESS_EMAIL_TO', 'reader@example.edu');
    const { buildDigest } = await import('../src/digest.js');
    const digest = buildDigest([
      role({ title: 'Business Analyst', company: 'Bengaluru Co', location: 'Bengaluru, Karnataka, India', category: 'Business Analyst' }),
      role({ title: 'Associate Consultant', company: 'Consultancy', category: 'Consulting' }),
      role({ title: 'Financial Analyst', company: 'Manufacturer', category: 'Corp Fin' })
    ], []);
    const headings = [...digest.html.matchAll(/<h2>([^<]*)<\/h2>/g)].map(match => match[1]);
    expect(headings).toEqual(['US: Consulting', 'US: Corporate finance and FP&amp;A', 'India: Mumbai, Delhi NCR and Bengaluru'].map(value => value.replace('&amp;', '&')));
    expect(digest.subject).toMatch(/^New business roles: 2 US, 1 India, /);
    expect(digest.html).not.toContain('Notion');
  });

  it("leaves out the graduation hint, which is Laksh's June 2028 resume date", async () => {
    vi.resetModules();
    vi.stubEnv('JOB_PROFILE', 'business');
    vi.stubEnv('BUSINESS_EMAIL_TO', 'reader@example.edu');
    const { buildDigest } = await import('../src/digest.js');
    const digest = buildDigest([role({ title: 'Strategy Analyst', graduationClaim: 'JUNE_2028' })], []);
    for (const body of [digest.html, digest.text]) {
      expect(body).not.toContain('Claim graduation');
      expect(body).not.toContain('2028');
      expect(body).toContain('ref ');
    }
  });
});
