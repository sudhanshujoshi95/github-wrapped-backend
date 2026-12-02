'use strict';

const { analyzeCalendar } = require('./calendar');
const { analyzeLanguages } = require('./languages');
const { analyzeRepositories } = require('./repositories');
const { analyzePullRequests, analyzeIssues, analyzeReviews, analyzeStars } = require('./collaboration');
const { analyzeCommitClock } = require('./commitClock');
const { buildPersona } = require('./persona');
const { buildSlides } = require('./slides');
const { ratio } = require('./util');

const SECTIONS = [
  'meta', 'profile', 'summary', 'privateWork', 'calendar', 'languages', 'repositories', 'pullRequests',
  'issues', 'reviews', 'commitClock', 'stars', 'persona', 'slides',
];

function buildProfile(user) {
  return {
    login: user.login,
    name: user.name,
    avatarUrl: user.avatarUrl,
    url: user.url,
    bio: user.bio,
    company: user.company,
    location: user.location,
    websiteUrl: user.websiteUrl,
    twitterUsername: user.twitterUsername,
    createdAt: user.createdAt,
    yearsOnGitHub: null,
    followers: user.followers?.totalCount ?? 0,
    following: user.following?.totalCount ?? 0,
    publicRepositories: user.publicRepos?.totalCount ?? 0,
  };
}

/**
 * Turns raw GitHub data into the Wrapped response.
 * @param raw  output of fetchWrappedData
 * @param ctx  { year, range, timeZone, mode, now }
 */
/**
 * Private work GitHub counts but won't describe. `restrictedContributionsCount` is "contributions
 * the viewer cannot access": they are in the calendar totals, but not in the per-repository,
 * language, PR or commit details.
 */
function analyzePrivateWork(cc, calendar, { mode, access, recovered = 0 }) {
  const contributions = cc.restrictedContributionsCount ?? 0;
  let reason = null;
  if (contributions > 0) {
    if (recovered > 0) reason = 'reconstructed';
    else if (mode === 'public') reason = 'public_lookup';
    else if (access?.type === 'github-app') reason = 'app_not_installed';
    else if (access?.privateRepoAccess === false) reason = 'needs_private_access';
    else if (access?.privateRepoAccess === true) reason = 'organization_restricted';
    else reason = 'unknown';
  }
  return {
    contributions,
    share: ratio(contributions, calendar.totalContributions),
    // Reconstructed = the private repos were read directly, so their details are included.
    detailsHidden: contributions > 0 && recovered === 0,
    recoveredRepositories: recovered,
    reason,
  };
}

function buildWrapped(raw, { year, range, timeZone = null, mode, access = null, now = new Date() }) {
  const { user } = raw;
  const cc = user.contributionsCollection;

  const profile = buildProfile(user);
  profile.yearsOnGitHub = Math.max(0, year - new Date(user.createdAt).getUTCFullYear());

  const calendar = analyzeCalendar(cc.contributionCalendar, {
    year,
    lastDate: range.lastCalendarDate ?? range.toDate,
    isCurrentYear: range.isCurrentYear,
  });

  const pullRequests = analyzePullRequests(raw.activity, { login: user.login });
  const issues = analyzeIssues(raw.activity);

  // PR/issue totals come from search when available so the summary matches the PR/issue
  // sections (search can see private repos the token has access to; the contribution
  // counters report those only as anonymous "restricted" contributions).
  const summary = {
    totalContributions: calendar.totalContributions,
    // Plus default-branch commits read directly from private repos the graph hides.
    commits: cc.totalCommitContributions + (cc.commitContributionsByRepository ?? [])
      .filter((c) => c.discovered).reduce((sum, c) => sum + c.contributions.totalCount, 0),
    pullRequests: pullRequests?.opened ?? cc.totalPullRequestContributions,
    issues: issues?.opened ?? cc.totalIssueContributions,
    reviews: cc.totalPullRequestReviewContributions,
    repositoriesCreated: cc.totalRepositoryContributions,
    privateContributions: cc.restrictedContributionsCount,
    activeDays: calendar.activeDays,
  };

  const languages = analyzeLanguages(cc.commitContributionsByRepository);
  const repositories = analyzeRepositories(user, { year });
  const reviews = analyzeReviews(cc);
  const commitClock = analyzeCommitClock(raw.commitSample, { timeZone });
  const stars = analyzeStars(raw.stars);
  const privateWork = analyzePrivateWork(cc, calendar, { mode, access, recovered: raw.discoveredRepositories ?? 0 });

  const wrapped = {
    meta: {
      username: user.login,
      year,
      from: range.from,
      to: range.to,
      isCurrentYear: range.isCurrentYear,
      mode,
      access,
      // 'profile' = daily counts from the public profile calendar (matches github.com); 'api' = GraphQL.
      calendarSource: raw.calendarSource ?? 'api',
      includesPrivate: mode === 'authenticated' || cc.hasAnyRestrictedContributions,
      generatedAt: now.toISOString(),
      notes: [],
    },
    profile,
    summary,
    privateWork,
    calendar,
    languages,
    repositories,
    pullRequests,
    issues,
    reviews,
    commitClock,
    stars,
  };

  wrapped.persona = buildPersona(wrapped);
  wrapped.slides = buildSlides(wrapped);

  const notes = wrapped.meta.notes;
  if (!pullRequests) notes.push('Pull request and issue details were unavailable from GitHub search.');
  else if (pullRequests.sampled) notes.push(`Pull request details are based on the first ${pullRequests.analyzed} of ${pullRequests.opened}.`);
  if (!raw.commitSample) notes.push('Commit clock was unavailable for this request.');
  else if (commitClock) notes.push('Commit clock is sampled from default-branch commits in your top repositories.');
  if (stars && !stars.complete) notes.push('Stars given is a lower bound; you starred more than we paged through.');
  const hidden = privateWork.contributions.toLocaleString('en-US');
  if (privateWork.reason === 'reconstructed') {
    notes.push(`GitHub's contribution graph only reports your private work as an anonymous count, so ${privateWork.recoveredRepositories} private ${privateWork.recoveredRepositories === 1 ? 'repository was' : 'repositories were'} read directly (your default-branch commits).`);
  } else if (privateWork.reason === 'public_lookup') {
    notes.push(`${hidden} private contributions are counted in the totals but not shown in detail. Sign in to see more.`);
  } else if (privateWork.reason === 'needs_private_access') {
    notes.push(`${hidden} private contributions are counted in your totals. Sign in with private repository access to include their details.`);
  } else if (privateWork.reason === 'app_not_installed') {
    notes.push(`${hidden} private contributions are counted in your totals. Install the app on the account or organization that owns them to include their details.`);
  } else if (privateWork.reason === 'organization_restricted') {
    notes.push(`${hidden} private contributions are counted in your totals, but their organizations haven't approved this app, so their details stay hidden.`);
  } else if (privateWork.reason === 'unknown') {
    notes.push(`${hidden} private contributions are counted in your totals but their details aren't visible to this app.`);
  } else if (mode === 'public') {
    notes.push('Public data only. Sign in to include private contributions.');
  }

  return wrapped;
}

module.exports = { buildWrapped, SECTIONS };
