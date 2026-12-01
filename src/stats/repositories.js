'use strict';

const { ownerOf } = require('./util');

const repoSummary = (repo) => ({
  name: repo.name,
  nameWithOwner: repo.nameWithOwner,
  url: repo.url,
  isPrivate: Boolean(repo.isPrivate),
  stars: repo.stargazerCount ?? 0,
  forks: repo.forkCount ?? 0,
  language: repo.primaryLanguage?.name ?? null,
  languageColor: repo.primaryLanguage?.color ?? null,
});

function analyzeRepositories(user, { year }) {
  const login = user.login.toLowerCase();
  const contributions = [...(user.contributionsCollection?.commitContributionsByRepository ?? [])]
    .sort((a, b) => b.contributions.totalCount - a.contributions.totalCount);

  let commitsToOwn = 0;
  let commitsToOthers = 0;
  const top = contributions.map((c) => {
    const isOwn = ownerOf(c.repository.nameWithOwner) === login;
    if (isOwn) commitsToOwn += c.contributions.totalCount;
    else commitsToOthers += c.contributions.totalCount;
    return { ...repoSummary(c.repository), commits: c.contributions.totalCount, isOwn };
  });

  const created = (user.recentRepos?.nodes ?? [])
    .filter((r) => r.createdAt?.startsWith(`${year}-`))
    .map((r) => ({ ...repoSummary(r), createdAt: r.createdAt, isFork: Boolean(r.isFork), description: r.description }));

  const mostStarred = user.topStarredRepos?.nodes?.[0];

  return {
    contributedTo: contributions.length,
    externalRepositories: top.filter((r) => !r.isOwn).length,
    commitsToOwnRepositories: commitsToOwn,
    commitsToOtherRepositories: commitsToOthers,
    top: top.slice(0, 5),
    created: {
      count: created.length,
      starsEarned: created.reduce((sum, r) => sum + r.stars, 0),
      list: created,
    },
    mostStarred: mostStarred ? repoSummary(mostStarred) : null,
  };
}

module.exports = { analyzeRepositories };
