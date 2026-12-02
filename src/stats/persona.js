'use strict';

const { round } = require('./util');

const ARCHETYPES = {
  machine: { title: 'The Machine', description: 'Commits on commits. You ship relentlessly.' },
  collaborator: { title: 'The Collaborator', description: 'PRs and reviews are your love language.' },
  reviewer: { title: 'The Gatekeeper', description: 'Nothing merges without your eyes on it.' },
  builder: { title: 'The Architect', description: 'Always starting something new.' },
  polyglot: { title: 'The Polyglot', description: 'You speak many languages fluently.' },
  marathoner: { title: 'The Marathoner', description: 'Day after day after day. Consistency is your superpower.' },
  nightOwl: { title: 'The Night Owl', description: 'Your best code happens after dark.' },
  openSource: { title: 'The Open Sourcerer', description: 'Your commits land far beyond your own repos.' },
  quiet: { title: 'The Quiet Coder', description: 'A calm year — every contribution counted.' },
};

function buildPersona({ summary, calendar, languages, repositories, pullRequests, commitClock, stars }) {
  const night = commitClock?.timeOfDay.find((b) => b.id === 'night')?.share ?? 0;
  const morning = commitClock?.timeOfDay.find((b) => b.id === 'early')?.share ?? 0;
  // Only public repos owned by someone else count as open source (not your employer's private repos).
  const openSourceCommits = repositories.top
    .filter((r) => !r.isOwn && !r.isPrivate)
    .reduce((sum, r) => sum + r.commits, 0);
  const openSourceWork = openSourceCommits + (pullRequests?.toOpenSource ?? 0) * 5;

  const scores = {
    machine: summary.commits / 600,
    collaborator: (summary.pullRequests + summary.reviews) / 150,
    reviewer: summary.reviews / 120,
    builder: summary.repositoriesCreated / 12,
    polyglot: languages.significantCount / 5,
    marathoner: calendar.longestStreak.length / 45,
    nightOwl: commitClock && commitClock.commitsAnalyzed >= 30 ? night / 0.35 : 0,
    openSource: openSourceWork / 200,
  };
  const [bestKey, bestScore] = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  const archetypeKey = bestScore >= 0.25 ? bestKey : 'quiet';

  const badges = [];
  const award = (condition, id, title, description) => {
    if (condition) badges.push({ id, title, description });
  };
  const streak = calendar.longestStreak.length;
  award(streak >= 30, 'streak-master', 'Streak Master', `${streak} days in a row`);
  award(calendar.activeDayRatio >= 0.6, 'clockwork', 'Clockwork',
    `Active on ${Math.round(calendar.activeDayRatio * 100)}% of days`);
  award(calendar.weekendShare >= 0.35 && calendar.totalContributions >= 50, 'weekend-warrior', 'Weekend Warrior',
    `${Math.round(calendar.weekendShare * 100)}% of your work happened on weekends`);
  award(night >= 0.3 && commitClock?.commitsAnalyzed >= 20, 'night-owl', 'Night Owl', 'Most at home between 10 PM and 5 AM');
  award(morning >= 0.3 && commitClock?.commitsAnalyzed >= 20, 'early-bird', 'Early Bird', 'Shipping between 5 and 9 AM, before most people wake up');
  award(languages.significantCount >= 5, 'polyglot', 'Polyglot', `${languages.significantCount} languages with real usage`);
  award((pullRequests?.merged ?? 0) >= 50, 'merge-machine', 'Merge Machine', `${pullRequests?.merged} pull requests merged`);
  award(summary.reviews >= 50, 'code-reviewer', 'Code Reviewer', `${summary.reviews} reviews given`);
  award((pullRequests?.toOpenSource ?? 0) >= 10, 'open-sourcerer', 'Open Sourcerer',
    `${pullRequests?.toOpenSource} PRs to other people's public projects`);
  award((pullRequests?.toOtherRepositories ?? 0) - (pullRequests?.toOpenSource ?? 0) >= 25, 'team-player', 'Team Player',
    'Shipping with the team in shared repositories');
  award(summary.issues >= 20, 'bug-hunter', 'Bug Hunter', `${summary.issues} issues opened`);
  award(summary.repositoriesCreated >= 10, 'builder', 'Builder', `${summary.repositoriesCreated} new repositories`);
  award((stars?.given ?? 0) >= 100, 'stargazer', 'Stargazer', `${stars?.given} repositories starred`);
  award((pullRequests?.medianHoursToMerge ?? Infinity) <= 2 && (pullRequests?.merged ?? 0) >= 10,
    'speed-run', 'Speedrunner', 'Median PR merged in under two hours');

  return {
    archetype: { id: archetypeKey, ...ARCHETYPES[archetypeKey] },
    scores: Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, round(v, 2)])),
    badges,
  };
}

module.exports = { buildPersona, ARCHETYPES };
