'use strict';

const { round } = require('./util');

/**
 * Languages of the year, weighted by how much you committed: each repository's commits are
 * split across its languages in proportion to their share of the code (bytes).
 */
function analyzeLanguages(commitContributions = []) {
  const langs = new Map();

  for (const entry of commitContributions) {
    const commits = entry.contributions?.totalCount ?? 0;
    const repo = entry.repository || {};
    const edges = repo.languages?.edges ?? [];
    const size = edges.reduce((sum, e) => sum + e.size, 0);

    let parts;
    if (size > 0) {
      parts = edges.map((e) => ({ name: e.node.name, color: e.node.color, share: e.size / size }));
    } else if (repo.primaryLanguage) {
      parts = [{ ...repo.primaryLanguage, share: 1 }];
    } else {
      parts = [];
    }

    for (const part of parts) {
      const rec = langs.get(part.name) || { name: part.name, color: part.color ?? null, weight: 0, repositories: 0 };
      rec.weight += commits * part.share;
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
      commits: round(l.weight),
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
