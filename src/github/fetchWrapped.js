'use strict';

const { GitHubError } = require('../lib/errors');
const { fetchPublicCalendar, toContributionCalendar } = require('./publicCalendar');
const {
  PROFILE_QUERY,
  REPO_CONTRIBUTIONS_QUERY,
  TOP_REPOS_QUERY,
  PR_SEARCH_QUERY,
  COUNT_QUERY,
  ISSUE_SEARCH_QUERY,
  STARS_QUERY,
  buildCommitSampleQuery,
  buildRepoHistoryQuery,
} = require('./queries');

// Caps keep a heavy account well under 10s. Totals (PR/issue counts) are always exact; only the
// per-item details are capped, and the response says so in meta.notes.
const MAX_STAR_PAGES = 3; // up to 300 stars counted
const SAMPLE_REPOS = 4;
const SAMPLE_COMMITS_PER_REPO = 100;
const DISCOVER_REPOS = 8; // private repos read directly when the contribution graph hides them

/** Errors that mean "stop everything"; anything else in an optional section is swallowed. */
const isFatal = (err) => err?.code === 'bad_credentials' || err?.code === 'github_rate_limited';

async function optional(promise, logger, label) {
  try {
    return await promise;
  } catch (err) {
    if (isFatal(err)) throw err;
    logger.warn(`Optional section "${label}" skipped: ${err?.code} ${err?.message}`);
    return null;
  }
}

/** Splits [fromDate, toDate] into two date windows so two 100-item searches run in parallel. */
function halves(fromDate, toDate) {
  const from = Date.parse(`${fromDate}T00:00:00Z`);
  const to = Date.parse(`${toDate}T00:00:00Z`);
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  const mid = from + Math.floor((to - from) / 86_400_000 / 2) * 86_400_000;
  if (mid <= from) return [`${fromDate}..${toDate}`];
  return [`${fromDate}..${day(mid)}`, `${day(mid + 86_400_000)}..${toDate}`];
}

async function fetchActivity(client, { login, token, range }) {
  const window = `${range.fromDate}..${range.toDate}`;
  const search = (query, q) => client.graphql(query, { q }, token).then((d) => d.search);

  const [prPages, merged, issues] = await Promise.all([
    Promise.all(halves(range.fromDate, range.toDate)
      .map((w) => search(PR_SEARCH_QUERY, `author:${login} is:pr created:${w}`))),
    search(COUNT_QUERY, `author:${login} is:pr is:merged created:${window}`),
    search(ISSUE_SEARCH_QUERY, `author:${login} is:issue created:${window}`),
  ]);

  return {
    pullRequests: {
      total: prPages.reduce((sum, p) => sum + p.issueCount, 0),
      merged: merged.issueCount,
      nodes: prPages.flatMap((p) => p.nodes),
    },
    issues: { total: issues.issueCount, nodes: issues.nodes },
  };
}

async function fetchStarsGiven(client, { login, token, range }) {
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const edges = [];
  let cursor = null;
  let complete = true;
  for (let page = 0; page < MAX_STAR_PAGES; page += 1) {
    const data = await client.graphql(STARS_QUERY, { login, cursor }, token);
    const conn = data.user?.starredRepositories;
    if (!conn) break;
    edges.push(...conn.edges);
    const oldest = conn.edges[conn.edges.length - 1];
    if (!conn.pageInfo.hasNextPage || !oldest || Date.parse(oldest.starredAt) < from) break;
    if (page === MAX_STAR_PAGES - 1) complete = false;
    cursor = conn.pageInfo.endCursor;
  }
  return {
    complete,
    edges: edges.filter((e) => {
      const t = Date.parse(e.starredAt);
      return t >= from && t <= to;
    }),
  };
}

async function fetchCommitSample(client, { login, token, range }) {
  const vars = { login, from: range.from, to: range.to, count: SAMPLE_REPOS };
  const { user } = await client.graphql(TOP_REPOS_QUERY, vars, token);
  if (!user) return null;
  const repos = [...user.contributionsCollection.commitContributionsByRepository]
    .sort((a, b) => b.contributions.totalCount - a.contributions.totalCount)
    .map((c) => c.repository.nameWithOwner);
  return sampleCommits(client, { authorId: user.id, repos, token, range });
}

/** Up to 100 of the user's default-branch commits from each repo, for the commit clock. */
async function sampleCommits(client, { authorId, repos, token, range }) {
  if (!repos.length) return [];
  const variables = { authorId, since: range.from, until: range.to };
  repos.forEach((nameWithOwner, i) => {
    const [owner, name] = nameWithOwner.split('/');
    variables[`owner${i}`] = owner;
    variables[`name${i}`] = name;
  });

  const data = await client.graphql(
    buildCommitSampleQuery(repos.length, SAMPLE_COMMITS_PER_REPO),
    variables,
    token,
    { timeout: 12_000 },
  );

  return repos.map((nameWithOwner, i) => ({
    nameWithOwner,
    commits: data[`r${i}`]?.defaultBranchRef?.target?.history?.nodes ?? [],
  }));
}

/**
 * GitHub's contribution graph can hide a user's private work entirely, even from their own
 * token: it reports it only as anonymous "restricted" contributions with no repositories.
 * (Seen with organisation repos the user is an admin of and can read.) The PR search still
 * finds that work, so take the private repos from the user's PRs and read them directly:
 * default-branch commits by the user in the window, plus languages and metadata.
 * Returns entries shaped like commitContributionsByRepository items.
 */
async function discoverPrivateRepos(client, { user, activity, token, range }) {
  const known = new Set(user.contributionsCollection.commitContributionsByRepository
    .map((c) => c.repository.nameWithOwner.toLowerCase()));
  const prCounts = new Map();
  for (const pr of activity?.pullRequests.nodes ?? []) {
    const name = pr?.repository?.nameWithOwner;
    if (!name || !pr.repository.isPrivate || known.has(name.toLowerCase())) continue;
    prCounts.set(name, (prCounts.get(name) ?? 0) + 1);
  }
  const candidates = [...prCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, DISCOVER_REPOS).map(([name]) => name);
  if (!candidates.length) return [];

  const variables = { authorId: user.id, since: range.from, until: range.to };
  candidates.forEach((nameWithOwner, i) => {
    const [owner, name] = nameWithOwner.split('/');
    variables[`owner${i}`] = owner;
    variables[`name${i}`] = name;
  });
  const data = await client.graphql(buildRepoHistoryQuery(candidates.length), variables, token, { timeout: 15_000 });

  return candidates
    .map((_, i) => data[`r${i}`])
    .filter(Boolean)
    .map((repo) => {
      const { defaultBranchRef, ...details } = repo;
      return {
        contributions: { totalCount: defaultBranchRef?.target?.history?.totalCount ?? 0 },
        repository: details,
        discovered: true,
      };
    })
    .filter((entry) => entry.contributions.totalCount > 0);
}

/**
 * If GitHub's public profile calendar shows more contributions than the API returned, use the
 * profile's daily counts (that's what people see on GitHub) and count the difference as
 * private work the API won't describe. Returns which source the calendar came from.
 */
function reconcileWithProfileCalendar(cc, profileCalendar, range) {
  if (!profileCalendar) return 'api';
  const days = profileCalendar.days.filter((d) => d.date >= range.fromDate && d.date <= (range.lastCalendarDate ?? range.toDate));
  const profileTotal = days.reduce((sum, d) => sum + d.count, 0);
  const apiTotal = cc.contributionCalendar?.totalContributions ?? 0;
  if (profileTotal <= apiTotal) return 'api';

  cc.contributionCalendar = toContributionCalendar(days);
  cc.restrictedContributionsCount = (cc.restrictedContributionsCount ?? 0) + (profileTotal - apiTotal);
  cc.hasAnyRestrictedContributions = true;
  return 'profile';
}

/**
 * Everything the stats layer needs for one user and year, fetched as parallel GitHub calls.
 * Profile and per-repo contributions are required; PR/issue search, stars and the commit
 * sample degrade to null if GitHub has trouble with them.
 */
async function fetchWrappedData(client, {
  login, token, range, logger = console, publicCalendar = false, pageFetch = globalThis.fetch,
  discoverPrivate = false,
}) {
  const vars = { login, from: range.from, to: range.to };
  const notFound = () => new GitHubError(404, 'user_not_found', 'No GitHub user with that username.');

  const [profile, repoContributions, activity, stars, commitSample, profileCalendar] = await Promise.all([
    client.graphql(PROFILE_QUERY, vars, token),
    client.graphql(REPO_CONTRIBUTIONS_QUERY, vars, token),
    optional(fetchActivity(client, { login, token, range }), logger, 'activity'),
    optional(fetchStarsGiven(client, { login, token, range }), logger, 'stars'),
    optional(fetchCommitSample(client, { login, token, range }), logger, 'commitSample'),
    publicCalendar ? optional(fetchPublicCalendar(login, range, { fetchImpl: pageFetch }), logger, 'profileCalendar') : null,
  ]);

  if (!profile?.user || !repoContributions?.user) throw notFound();

  const user = {
    ...profile.user,
    contributionsCollection: {
      ...profile.user.contributionsCollection,
      commitContributionsByRepository:
        repoContributions.user.contributionsCollection.commitContributionsByRepository,
    },
  };
  const calendarSource = reconcileWithProfileCalendar(user.contributionsCollection, profileCalendar, range);

  // Signed-in users only: recover private work the contribution graph hides (see above).
  let discovered = [];
  let sample = commitSample;
  if (discoverPrivate && user.contributionsCollection.restrictedContributionsCount > 0) {
    discovered = (await optional(discoverPrivateRepos(client, { user, activity, token, range }), logger, 'privateRepos')) ?? [];
    if (discovered.length) {
      const cc = user.contributionsCollection;
      cc.commitContributionsByRepository = [...cc.commitContributionsByRepository, ...discovered];
      // Re-sample the commit clock from the real top repositories.
      const top = [...cc.commitContributionsByRepository]
        .sort((a, b) => b.contributions.totalCount - a.contributions.totalCount)
        .slice(0, SAMPLE_REPOS)
        .map((c) => c.repository.nameWithOwner);
      sample = (await optional(sampleCommits(client, { authorId: user.id, repos: top, token, range }), logger, 'commitSample')) ?? commitSample;
    }
  }

  return { user, activity, stars, commitSample: sample, calendarSource, discoveredRepositories: discovered.length };
}

module.exports = { fetchWrappedData };
