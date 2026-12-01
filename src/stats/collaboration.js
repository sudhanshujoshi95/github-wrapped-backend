'use strict';

const { median, ratio, round, tally, ownerOf } = require('./util');

const HOUR_MS = 3_600_000;

function analyzePullRequests(activity, { login }) {
  if (!activity) return null;
  const { total, merged, nodes: raw } = activity.pullRequests;
  const nodes = raw.filter((pr) => pr && pr.createdAt);
  const me = login.toLowerCase();

  const mergeHours = nodes
    .filter((pr) => pr.merged && pr.mergedAt)
    .map((pr) => ({ pr, hours: (Date.parse(pr.mergedAt) - Date.parse(pr.createdAt)) / HOUR_MS }));
  const fastest = mergeHours.reduce((best, m) => (m.hours < (best?.hours ?? Infinity) ? m : best), null);
  const biggest = nodes.reduce(
    (best, pr) => (pr.additions + pr.deletions > (best ? best.additions + best.deletions : -1) ? pr : best),
    null,
  );

  const medianHours = median(mergeHours.map((m) => m.hours));

  return {
    opened: total,
    merged,
    mergeRate: ratio(merged, total),
    analyzed: nodes.length,
    sampled: nodes.length < total,
    stillOpen: nodes.filter((pr) => pr.state === 'OPEN').length,
    closedWithoutMerge: nodes.filter((pr) => pr.state === 'CLOSED' && !pr.merged).length,
    linesAdded: nodes.reduce((sum, pr) => sum + (pr.additions || 0), 0),
    linesDeleted: nodes.reduce((sum, pr) => sum + (pr.deletions || 0), 0),
    medianHoursToMerge: medianHours === null ? null : round(medianHours),
    fastestMerge: fastest
      ? { title: fastest.pr.title, url: fastest.pr.url, repository: fastest.pr.repository?.nameWithOwner, minutes: Math.round(fastest.hours * 60) }
      : null,
    biggest: biggest
      ? {
        title: biggest.title,
        url: biggest.url,
        repository: biggest.repository?.nameWithOwner,
        additions: biggest.additions,
        deletions: biggest.deletions,
        changedFiles: biggest.changedFiles,
      }
      : null,
    toOtherRepositories: nodes.filter((pr) => ownerOf(pr.repository?.nameWithOwner) !== me).length,
    toOpenSource: nodes.filter((pr) => ownerOf(pr.repository?.nameWithOwner) !== me && !pr.repository?.isPrivate).length,
    topRepositories: tally(nodes, (pr) => pr.repository?.nameWithOwner)
      .slice(0, 3)
      .map(({ key, count }) => ({ nameWithOwner: key, count })),
  };
}

function analyzeIssues(activity) {
  if (!activity) return null;
  const nodes = activity.issues.nodes.filter((i) => i && i.createdAt);
  return {
    opened: activity.issues.total,
    analyzed: nodes.length,
    closed: nodes.filter((i) => i.state === 'CLOSED').length,
    topRepositories: tally(nodes, (i) => i.repository?.nameWithOwner)
      .slice(0, 3)
      .map(({ key, count }) => ({ nameWithOwner: key, count })),
  };
}

function analyzeReviews(contributionsCollection) {
  const byRepo = contributionsCollection?.pullRequestReviewContributionsByRepository ?? [];
  return {
    total: contributionsCollection?.totalPullRequestReviewContributions ?? 0,
    repositories: byRepo.length,
    topRepositories: [...byRepo]
      .sort((a, b) => b.contributions.totalCount - a.contributions.totalCount)
      .slice(0, 3)
      .map((r) => ({ nameWithOwner: r.repository.nameWithOwner, url: r.repository.url, count: r.contributions.totalCount })),
  };
}

function analyzeStars(stars) {
  if (!stars) return null;
  const { edges, complete } = stars;
  return {
    given: edges.length,
    complete,
    topLanguages: tally(edges, (e) => e.node.primaryLanguage?.name)
      .slice(0, 3)
      .map(({ key, count }) => ({ name: key, count })),
    mostPopular: edges.reduce(
      (best, e) => (e.node.stargazerCount > (best?.stars ?? -1)
        ? { nameWithOwner: e.node.nameWithOwner, url: e.node.url, stars: e.node.stargazerCount }
        : best),
      null,
    ),
    recent: edges.slice(0, 5).map((e) => ({
      nameWithOwner: e.node.nameWithOwner,
      url: e.node.url,
      stars: e.node.stargazerCount,
      starredAt: e.starredAt,
    })),
  };
}

module.exports = { analyzePullRequests, analyzeIssues, analyzeReviews, analyzeStars };
