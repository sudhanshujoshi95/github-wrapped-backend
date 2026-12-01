'use strict';

const { round } = require('./util');

/**
 * Languages of the year. Every repository you committed to adds its languages by their share
 * of the repository's code (bytes), weighted by the square root of your commits there, so one
 * very busy repository doesn't drown out all the others. (Same method as git-wrapped.com,
 * gabriel-pineda/git-wrapped-api, MIT.)
 */
function analyzeLanguages(commitContributions = []) {
  const langs = new Map();

  for (const entry of commitContributions) {
    const commits = entry.contributions?.totalCount ?? 0;
    const weight = Math.sqrt(commits);
    const repo = entry.repository || {};
    const edges = repo.languages?.edges ?? [];
    // Share of the whole repository (totalSize), not just of the languages returned.
    const size = repo.languages?.totalSize || edges.reduce((sum, e) => sum + e.size, 0);

    let parts;
    if (size > 0) {
      parts = edges.map((e) => ({ name: e.node.name, color: e.node.color, share: e.size / size }));
    } else if (repo.primaryLanguage) {
      parts = [{ ...repo.primaryLanguage, share: 1 }];
    } else {
      parts = [];
    }

    for (const part of parts) {
      const rec = langs.get(part.name) || { name: part.name, color: part.color ?? null, weight: 0, commits: 0, repositories: 0 };
      rec.weight += weight * part.share;
      rec.commits += commits * part.share;
      rec.repositories += 1;
      langs.set(part.name, rec);
    }
  }

  const totalWeight = [...langs.values()].reduce((sum, l) => sum + l.weight, 0);
  const ranked = [...langs.values()]
    .filter((l) => l.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .map((l) => ({
      name: l.name,
      color: l.color,
      percent: totalWeight ? round((l.weight / totalWeight) * 100) : 0,
      commits: round(l.commits), // commits attributed to this language (by code share)
      repositories: l.repositories,
    }));

  return {
    favourite: ranked[0] ?? null,
    count: ranked.length,
    significantCount: ranked.filter((l) => l.percent >= 5).length,
    top: ranked.slice(0, 10),
  };
}

module.exports = { analyzeLanguages };
