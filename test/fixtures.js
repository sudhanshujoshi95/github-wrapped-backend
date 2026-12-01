'use strict';

/** Builds a contribution calendar for `year` from a { 'YYYY-MM-DD': count } map. */
function calendarFor(year, counts = {}, lastDate = `${year}-12-31`) {
  const weeks = [];
  let week = [];
  for (let t = Date.UTC(year, 0, 1); ; t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    if (date > lastDate) break;
    const weekday = new Date(t).getUTCDay();
    if (weekday === 0 && week.length) {
      weeks.push({ contributionDays: week });
      week = [];
    }
    week.push({ date, contributionCount: counts[date] || 0, weekday });
  }
  if (week.length) weeks.push({ contributionDays: week });
  const totalContributions = Object.values(counts).reduce((a, b) => a + b, 0);
  return { totalContributions, weeks };
}

function rawWrapped(overrides = {}) {
  const year = overrides.year ?? 2025;
  const user = {
    id: 'U_1',
    login: 'octocat',
    name: 'The Octocat',
    avatarUrl: 'https://avatars.example/octocat',
    bio: 'bio',
    company: null,
    location: 'Earth',
    websiteUrl: null,
    twitterUsername: null,
    url: 'https://github.com/octocat',
    createdAt: '2011-01-25T18:44:36Z',
    followers: { totalCount: 10 },
    following: { totalCount: 2 },
    publicRepos: { totalCount: 8 },
    recentRepos: {
      nodes: [
        {
          name: 'new-thing', nameWithOwner: 'octocat/new-thing', url: 'u', description: null, isPrivate: false,
          isFork: false, stargazerCount: 7, forkCount: 1, createdAt: `${year}-05-01T00:00:00Z`,
          primaryLanguage: { name: 'Go', color: '#00ADD8' }, languages: { nodes: [{ name: 'Go' }] },
        },
        {
          name: 'old-thing', nameWithOwner: 'octocat/old-thing', url: 'u', description: null, isPrivate: false,
          isFork: false, stargazerCount: 100, forkCount: 5, createdAt: '2015-05-01T00:00:00Z',
          primaryLanguage: null, languages: { nodes: [] },
        },
      ],
    },
    topStarredRepos: {
      nodes: [{ name: 'old-thing', nameWithOwner: 'octocat/old-thing', url: 'u', stargazerCount: 100, forkCount: 5, primaryLanguage: null }],
    },
    contributionsCollection: {
      totalCommitContributions: 40,
      totalIssueContributions: 3,
      totalPullRequestContributions: 5,
      totalPullRequestReviewContributions: 4,
      totalRepositoryContributions: 1,
      restrictedContributionsCount: 0,
      hasAnyRestrictedContributions: false,
      contributionCalendar: calendarFor(year, {
        [`${year}-03-01`]: 5, [`${year}-03-02`]: 6, [`${year}-03-03`]: 7, [`${year}-07-04`]: 20,
      }),
      commitContributionsByRepository: [
        {
          contributions: { totalCount: 30 },
          repository: {
            name: 'new-thing', nameWithOwner: 'octocat/new-thing', url: 'u', isPrivate: false, stargazerCount: 7,
            owner: { login: 'octocat' }, primaryLanguage: { name: 'Go', color: '#00ADD8' },
            languages: { edges: [{ size: 75, node: { name: 'Go', color: '#00ADD8' } }, { size: 25, node: { name: 'Shell', color: '#89e051' } }] },
          },
        },
        {
          contributions: { totalCount: 10 },
          repository: {
            name: 'lib', nameWithOwner: 'someone/lib', url: 'u', isPrivate: false, stargazerCount: 900,
            owner: { login: 'someone' }, primaryLanguage: { name: 'Rust', color: '#dea584' },
            languages: { edges: [] },
          },
        },
      ],
      pullRequestReviewContributionsByRepository: [
        { contributions: { totalCount: 4 }, repository: { nameWithOwner: 'someone/lib', url: 'u' } },
      ],
    },
  };

  return {
    user,
    activity: {
      pullRequests: {
        total: 2,
        merged: 1,
        nodes: [
          {
            title: 'Add feature', url: 'pr1', state: 'MERGED', merged: true,
            createdAt: `${year}-03-01T10:00:00Z`, mergedAt: `${year}-03-01T12:30:00Z`,
            additions: 120, deletions: 30, changedFiles: 4,
            repository: { nameWithOwner: 'someone/lib', owner: { login: 'someone' } },
          },
          {
            title: 'WIP', url: 'pr2', state: 'OPEN', merged: false, createdAt: `${year}-04-01T10:00:00Z`,
            mergedAt: null, additions: 5, deletions: 1, changedFiles: 1,
            repository: { nameWithOwner: 'octocat/new-thing', owner: { login: 'octocat' } },
          },
        ],
      },
      issues: {
        total: 1,
        nodes: [{ title: 'Bug', url: 'i1', state: 'CLOSED', createdAt: `${year}-02-01T00:00:00Z`, repository: { nameWithOwner: 'someone/lib' } }],
      },
    },
    stars: {
      complete: true,
      edges: [{ starredAt: `${year}-06-01T00:00:00Z`, node: { nameWithOwner: 'x/y', url: 'u', stargazerCount: 50, primaryLanguage: { name: 'Rust' } } }],
    },
    commitSample: [
      {
        nameWithOwner: 'octocat/new-thing',
        commits: [
          { authoredDate: `${year}-03-01T23:15:00+05:30`, additions: 10, deletions: 2, messageHeadline: 'Fix parser crash' },
          { authoredDate: `${year}-03-02T23:45:00+05:30`, additions: 300, deletions: 20, messageHeadline: 'Parser rewrite' },
          { authoredDate: `${year}-03-03T09:00:00+05:30`, additions: 1, deletions: 1, messageHeadline: 'fix typo in parser' },
        ],
      },
    ],
    ...overrides.raw,
  };
}

module.exports = { calendarFor, rawWrapped };
