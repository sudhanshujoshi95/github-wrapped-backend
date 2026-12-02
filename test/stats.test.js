'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { calendarFor, rawWrapped } = require('./fixtures');
const { analyzeCalendar } = require('../src/stats/calendar');
const { analyzeLanguages } = require('../src/stats/languages');
const { analyzeCommitClock, localTime } = require('../src/stats/commitClock');
const { buildWrapped } = require('../src/stats');
const { toLegacyResponse } = require('../src/stats/legacy');
const { yearRange } = require('../src/lib/validate');

test('calendar: streaks, breaks and busiest periods', () => {
  const cal = calendarFor(2025, {
    '2025-01-01': 1, '2025-01-02': 2, '2025-01-03': 3, // 3-day streak
    '2025-01-10': 9, // busiest day (a Friday)
    '2025-12-31': 1,
  });
  const s = analyzeCalendar(cal, { year: 2025, lastDate: '2025-12-31', isCurrentYear: false });
  assert.equal(s.totalContributions, 16);
  assert.equal(s.activeDays, 5);
  assert.equal(s.daysCounted, 365);
  assert.deepEqual(s.longestStreak, { length: 3, start: '2025-01-01', end: '2025-01-03' });
  assert.deepEqual(s.busiestDay, { date: '2025-01-10', count: 9, weekday: 'Friday' });
  assert.equal(s.busiestMonth.name, 'January');
  assert.equal(s.currentStreak, null);
  assert.deepEqual(s.longestBreak, { length: 354, start: '2025-01-11', end: '2025-12-30' });
  assert.equal(s.heatmap.length, 365);
});

test('calendar: ignores days outside the year and after lastDate; current streak forgives today', () => {
  const cal = calendarFor(2026, { '2026-05-08': 1, '2026-05-09': 1, '2026-05-11': 1 }, '2026-05-12');
  cal.weeks[0].contributionDays.unshift({ date: '2025-12-31', contributionCount: 50, weekday: 3 });
  const s = analyzeCalendar(cal, { year: 2026, lastDate: '2026-05-12', isCurrentYear: true });
  assert.equal(s.totalContributions, 3);
  assert.equal(s.currentStreak, 1); // today (05-12) not counted against you; 05-11 active, 05-10 not
  assert.equal(s.longestStreak.length, 2);
});

test('calendar: empty year', () => {
  const s = analyzeCalendar(calendarFor(2024), { year: 2024, lastDate: '2024-12-31', isCurrentYear: false });
  assert.equal(s.totalContributions, 0);
  assert.equal(s.busiestDay, null);
  assert.equal(s.busiestMonth, null);
  assert.equal(s.longestBreak, null);
  assert.equal(s.longestStreak.length, 0);
});

test('languages: code share weighted by the square root of commits', () => {
  const { user } = rawWrapped();
  const l = analyzeLanguages(user.contributionsCollection.commitContributionsByRepository);
  // Go: √30·0.75 = 4.108, Rust: √10 = 3.162 (primary fallback), Shell: √30·0.25 = 1.369 -> 8.639
  assert.deepEqual(l.top.map((x) => [x.name, x.percent]), [['Go', 47.5], ['Rust', 36.6], ['Shell', 15.8]]);
  assert.deepEqual(l.top.map((x) => x.commits), [22.5, 10, 7.5]);
  assert.equal(l.favourite.name, 'Go');
  assert.equal(l.significantCount, 3);
});

test('languages: share is of the whole repository (totalSize), matching git-wrapped.com', () => {
  // A repo whose 6 returned languages cover only half its code.
  const l = analyzeLanguages([{
    contributions: { totalCount: 4 },
    repository: { languages: { totalSize: 200, edges: [{ size: 60, node: { name: 'C++' } }, { size: 40, node: { name: 'HTML' } }] } },
  }, {
    contributions: { totalCount: 1 },
    repository: { languages: { totalSize: 10, edges: [{ size: 10, node: { name: 'HTML' } }] } },
  }]);
  // C++: √4·0.3 = 0.6; HTML: √4·0.2 + √1·1 = 1.4
  assert.deepEqual(l.top.map((x) => [x.name, x.percent]), [['HTML', 70], ['C++', 30]]);
});

test('commit clock: uses the author offset by default, or converts to a requested tz', () => {
  assert.deepEqual(localTime('2025-03-01T23:15:00+05:30'), { hour: 23, weekday: 6 });
  assert.equal(localTime('2025-03-01T23:15:00+05:30', 'UTC').hour, 17);

  const { commitSample } = rawWrapped();
  const c = analyzeCommitClock(commitSample);
  assert.equal(c.commitsAnalyzed, 3);
  assert.equal(c.peakHour.hour, 23);
  assert.equal(c.peakHour.label, '11 PM');
  assert.equal(c.persona, 'Night Owl', '11 PM counts as late night');
  assert.equal(c.dominantTimeOfDay.id, 'night');
  assert.equal(c.messages.fixCommits, 2);
  assert.equal(c.messages.topWords[0].word, 'parser');
  const withMerges = analyzeCommitClock([{ nameWithOwner: 'acme/app', commits: [
    ...Array.from({ length: 5 }, () => ({ authoredDate: '2025-03-01T10:00:00Z', messageHeadline: 'Merge pull request #1 from acme/feature-branch' })),
    { authoredDate: '2025-03-01T10:00:00Z', messageHeadline: 'Improve checkout flow' },
  ] }]);
  assert.deepEqual(withMerges.messages.topWords.map((w) => w.word), ['checkout', 'flow', 'improve'], 'merge commits are left out of word stats');
  const onlyMerges = analyzeCommitClock([{ nameWithOwner: 'acme/app', commits: [{ authoredDate: '2025-03-01T10:00:00Z', messageHeadline: 'Merge branch main' }] }]);
  assert.equal(onlyMerges.messages.averageLength, 0);
  assert.equal(withMerges.commitsAnalyzed, 6, 'but still count for the clock');
  assert.equal(analyzeCommitClock(null), null);
  assert.equal(analyzeCommitClock([{ nameWithOwner: 'a/b', commits: [] }]), null);
});

test('buildWrapped: full response with slides and persona', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const w = buildWrapped(rawWrapped(), { year: 2025, range: yearRange(2025, now), mode: 'public', now });

  assert.equal(w.meta.year, 2025);
  assert.equal(w.summary.totalContributions, 38);
  assert.equal(w.summary.commits, 40);
  assert.equal(w.calendar.busiestDay.date, '2025-07-04');
  assert.equal(w.calendar.longestStreak.length, 3);
  assert.equal(w.repositories.top[0].nameWithOwner, 'octocat/new-thing');
  assert.equal(w.repositories.commitsToOtherRepositories, 10);
  assert.equal(w.repositories.created.count, 1);
  assert.equal(w.repositories.mostStarred.stars, 100);
  assert.equal(w.pullRequests.merged, 1);
  assert.equal(w.pullRequests.mergeRate, 0.5);
  assert.equal(w.pullRequests.fastestMerge.minutes, 150);
  assert.equal(w.pullRequests.toOtherRepositories, 1);
  assert.equal(w.pullRequests.biggest.title, 'Add feature');
  assert.equal(w.issues.closed, 1);
  assert.equal(w.reviews.total, 4);
  assert.equal(w.stars.given, 1);
  assert.equal(w.profile.yearsOnGitHub, 14);
  assert.ok(w.persona.archetype.title);
  assert.equal(w.slides[0].id, 'intro');
  assert.ok(w.slides.some((s) => s.id === 'archetype'));
  assert.ok(w.meta.notes.some((n) => n.includes('Public data only')));
});

test('buildWrapped: survives missing optional sections', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const raw = rawWrapped({ raw: { activity: null, stars: null, commitSample: null } });
  const w = buildWrapped(raw, { year: 2025, range: yearRange(2025, now), mode: 'authenticated', now });
  assert.equal(w.pullRequests, null);
  assert.equal(w.commitClock, null);
  assert.equal(w.stars, null);
  assert.equal(w.meta.includesPrivate, true);
  assert.ok(w.slides.length >= 3);
});

test('legacy response keeps the shape the Flutter app parses', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const raw = rawWrapped();
  const legacy = toLegacyResponse(buildWrapped(raw, { year: 2025, range: yearRange(2025, now), mode: 'public', now }), raw);
  assert.equal(legacy.profileData.login, 'octocat');
  assert.deepEqual(legacy.profileData.followers, { totalCount: 10 });
  assert.deepEqual(legacy.mostActiveDay, { mostActiveDay: '2025-07-04', maxContributions: 20 });
  assert.deepEqual(legacy.mostContributedRepo, { mostContributedRepo: 'new-thing', maxCommits: 30 });
  assert.equal(typeof legacy.longestStreak, 'number');
  assert.deepEqual(legacy.mostUsedLanguages[0], { language: 'Go', count: 1 });
  assert.equal(legacy.reposIn2024.length, 1);
  assert.deepEqual(legacy.reposIn2024[0].languages, { nodes: [{ name: 'Go' }] });
  assert.equal(legacy.mergesDone, 1);
  assert.equal(legacy.prsAndIssuesIn2024.prsIn2024[0].repository.name, 'lib');
});

test('yearRange clamps the current year to now', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const r = yearRange(2026, now);
  assert.equal(r.from, '2026-01-01T00:00:00.000Z');
  assert.equal(r.to, now.toISOString());
  assert.equal(r.toDate, '2026-12-01');
  assert.equal(r.lastCalendarDate, '2026-12-02', 'one extra day for time zones ahead of UTC');
  assert.equal(r.isCurrentYear, true);
  assert.equal(yearRange(2025, now).lastCalendarDate, '2025-12-31');
  assert.equal(yearRange(2025, now).to, '2025-12-31T23:59:59.000Z');
});

test('persona: PRs to private team repos are not "open source"', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const raw = rawWrapped();
  const pr = raw.activity.pullRequests.nodes[0];
  const prs = Array.from({ length: 30 }, (_, i) => ({ ...pr, url: `p${i}`, repository: { nameWithOwner: 'acme/internal', isPrivate: true } }));
  raw.activity.pullRequests = { total: 30, merged: 30, nodes: prs };
  const w = buildWrapped(raw, { year: 2025, range: yearRange(2025, now), mode: 'public', now });
  assert.equal(w.pullRequests.toOtherRepositories, 30);
  assert.equal(w.pullRequests.toOpenSource, 0);
  assert.equal(w.summary.pullRequests, 30, 'summary agrees with the PR section');
  const ids = w.persona.badges.map((b) => b.id);
  assert.ok(!ids.includes('open-sourcerer'));
  assert.ok(ids.includes('team-player'));
});

test('privateWork: hidden private contributions get a slide and the right explanation', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const raw = rawWrapped();
  raw.user.contributionsCollection.restrictedContributionsCount = 30; // of 38 total
  const build = (mode, access) => buildWrapped(raw, { year: 2025, range: yearRange(2025, now), mode, access, now });

  const pub = build('public', null);
  assert.deepEqual(pub.privateWork, { contributions: 30, share: 0.789, detailsHidden: true, recoveredRepositories: 0, reason: 'public_lookup' });
  assert.equal(pub.slides[1].id, 'private-work');
  assert.equal(pub.slides[1].value, 30);

  assert.equal(build('authenticated', { scopes: ['read:user'], privateRepoAccess: false }).privateWork.reason, 'needs_private_access');
  const org = build('authenticated', { scopes: ['read:user', 'repo'], privateRepoAccess: true });
  assert.equal(org.privateWork.reason, 'organization_restricted');
  assert.ok(org.meta.notes.some((n) => n.includes("haven't approved this app")));
  assert.equal(build('authenticated', { scopes: null, privateRepoAccess: null }).privateWork.reason, 'unknown');
  const app = build('authenticated', { type: 'github-app', scopes: null, privateRepoAccess: true, installations: [] });
  assert.equal(app.privateWork.reason, 'app_not_installed');
  assert.ok(app.meta.notes.some((n) => n.includes('Install the app')));

  raw.user.contributionsCollection.restrictedContributionsCount = 0;
  const none = build('public', null);
  assert.equal(none.privateWork.reason, null);
  assert.ok(!none.slides.some((sl) => sl.id === 'private-work'));
});

test('parseContributionCalendar reads GitHub tooltips in any attribute order', () => {
  const { parseContributionCalendar, toContributionCalendar } = require('../src/github/publicCalendar');
  const html = `
    <td tabindex="0" data-date="2026-04-13" id="contribution-day-component-1-15" data-level="2"></td>
    <td id="contribution-day-component-0-15" data-date="2026-04-12"></td>
    <td data-date="2026-04-14" id="x-3"></td>
    <tool-tip id="t1" for="contribution-day-component-1-15" class="sr-only">15 contributions on April 13th.</tool-tip>
    <tool-tip id="t2" for="contribution-day-component-0-15" class="sr-only">No contributions on April 12th.</tool-tip>
    <tool-tip id="t3" for="x-3" class="sr-only">1,204 contributions on April 14th.</tool-tip>`;
  const cal = parseContributionCalendar(html);
  assert.deepEqual(cal.days, [
    { date: '2026-04-12', count: 0 }, { date: '2026-04-13', count: 15 }, { date: '2026-04-14', count: 1204 },
  ]);
  assert.equal(cal.total, 1219);
  const gql = toContributionCalendar(cal.days);
  assert.equal(gql.weeks.length, 1); // Apr 12 2026 is a Sunday
  assert.equal(gql.weeks[0].contributionDays[1].weekday, 1);
  assert.throws(() => parseContributionCalendar('<html>changed layout</html>'), /No contribution days/);
});

test('commit clock: persona, % line and highlighted hour always agree', () => {
  const at = (h, n) => Array.from({ length: n }, () => ({ authoredDate: `2025-03-03T${String(h).padStart(2, '0')}:30:00+05:30`, messageHeadline: 'work' }));
  // Lots of commits spread over 9–11 AM but the single busiest hour is noon: before the fix
  // this said "Early Bird" with a 12 PM peak. Now it's a Daytime Coder peaking in daytime.
  const c = analyzeCommitClock([{ nameWithOwner: 'a/b', commits: [...at(9, 6), ...at(10, 6), ...at(11, 6), ...at(12, 8), ...at(7, 3)] }]);
  assert.equal(c.persona, 'Daytime Coder');
  assert.equal(c.dominantTimeOfDay.id, 'day');
  assert.ok(c.peakHour.hour >= 9 && c.peakHour.hour <= 16, 'highlighted hour sits inside the persona\'s part of the day');
  // 10 AM is daytime, not "Early Bird".
  assert.equal(analyzeCommitClock([{ nameWithOwner: 'a/b', commits: at(10, 5) }]).persona, 'Daytime Coder');
  assert.equal(analyzeCommitClock([{ nameWithOwner: 'a/b', commits: at(6, 5) }]).persona, 'Early Bird');
});

test('commit clock: github.com web commits (stamped in UTC) are skipped unless a time zone is given', () => {
  const local = Array.from({ length: 4 }, () => ({ authoredDate: '2025-03-03T19:00:00+05:30', messageHeadline: 'work' }));
  const web = Array.from({ length: 10 }, () => ({ authoredDate: '2025-03-03T06:00:00+00:00', messageHeadline: 'Merge pull request', committedViaWeb: true }));
  const noTz = analyzeCommitClock([{ nameWithOwner: 'a/b', commits: [...local, ...web] }]);
  assert.equal(noTz.commitsAnalyzed, 4);
  assert.equal(noTz.persona, 'Evening Hacker');
  // With the viewer's time zone, the UTC web commits land at their true local time (11:30 AM IST).
  const ist = analyzeCommitClock([{ nameWithOwner: 'a/b', commits: [...local, ...web] }], { timeZone: 'Asia/Kolkata' });
  assert.equal(ist.commitsAnalyzed, 14);
  assert.equal(ist.peakHour.hour, 11);
});
