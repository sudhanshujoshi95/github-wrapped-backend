'use strict';

/**
 * The original response shape, kept so the existing Flutter app
 * (github-wrapped-frontend, GitHubData.fromJson) keeps working unchanged.
 * Field names like `reposIn2024` are part of that contract and hold the requested year's data.
 */
function toLegacyResponse(wrapped, raw) {
  const { user } = raw;
  const year = wrapped.meta.year;
  const inYear = (iso) => typeof iso === 'string' && iso.startsWith(`${year}-`);
  const topRepo = wrapped.repositories.top[0];
  const mostStarred = wrapped.repositories.mostStarred;
  const prNodes = (raw.activity?.pullRequests.nodes ?? []).filter((n) => n && n.createdAt);
  const issueNodes = (raw.activity?.issues.nodes ?? []).filter((n) => n && n.createdAt);
  const short = (n) => ({ title: n.title, createdAt: n.createdAt, repository: { name: n.repository?.nameWithOwner?.split('/')[1] } });

  return {
    profileData: {
      login: user.login,
      name: user.name,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
      company: user.company,
      location: user.location,
      createdAt: user.createdAt,
      publicRepos: { totalCount: user.publicRepos?.totalCount ?? 0 },
      followers: { totalCount: user.followers?.totalCount ?? 0 },
      following: { totalCount: user.following?.totalCount ?? 0 },
    },
    mostActiveDay: {
      mostActiveDay: wrapped.calendar.busiestDay?.date ?? null,
      maxContributions: wrapped.calendar.busiestDay?.count ?? 0,
    },
    mostContributedRepo: {
      mostContributedRepo: topRepo?.name ?? null,
      maxCommits: topRepo?.commits ?? 0,
    },
    longestStreak: wrapped.calendar.longestStreak.length,
    mostUsedLanguages: wrapped.languages.top.map((l) => ({ language: l.name, count: l.repositories })),
    mostStarredRepo: mostStarred ? { name: mostStarred.name, stargazerCount: mostStarred.stars } : null,
    reposIn2024: (user.recentRepos?.nodes ?? [])
      .filter((r) => inYear(r.createdAt))
      .map((r) => ({
        name: r.name,
        stargazerCount: r.stargazerCount,
        forkCount: r.forkCount,
        createdAt: r.createdAt,
        languages: { nodes: (r.languages?.nodes ?? []).map((l) => ({ name: l.name })) },
      })),
    mergesDone: wrapped.pullRequests?.merged ?? 0,
    prsAndIssuesIn2024: {
      prsIn2024: prNodes.map(short),
      issuesIn2024: issueNodes.map(short),
    },
    year,
  };
}

module.exports = { toLegacyResponse };
