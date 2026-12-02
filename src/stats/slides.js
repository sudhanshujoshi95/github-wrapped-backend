'use strict';

const { formatDay } = require('./util');

const fmt = (n) => Number(n).toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);

/**
 * The story, in order — one card per screen, Spotify-Wrapped style. Cards without data are
 * dropped so a quiet year still reads well.
 */
function buildSlides(w) {
  const name = w.profile.name || w.profile.login;
  const { calendar, languages, repositories, pullRequests, reviews, commitClock, stars, persona, privateWork } = w;

  const slides = [
    {
      id: 'intro',
      title: `${name}'s ${w.meta.year} on GitHub`,
      value: calendar.totalContributions,
      unit: plural(calendar.totalContributions, 'contribution'),
      caption: `across ${fmt(calendar.activeDays)} active ${plural(calendar.activeDays, 'day')}`,
    },
    privateWork.contributions >= 10 && privateWork.share >= 0.1 && {
      id: 'private-work',
      title: 'Behind closed doors',
      value: privateWork.contributions,
      unit: `private ${plural(privateWork.contributions, 'contribution')}`,
      caption: `${privateWork.share >= 1 ? 100 : Math.min(99, Math.round(privateWork.share * 100))}% of everything you shipped this year happened in private repositories`,
    },
    calendar.busiestDay && {
      id: 'busiest-day',
      title: 'Your biggest day',
      value: calendar.busiestDay.count,
      unit: plural(calendar.busiestDay.count, 'contribution'),
      caption: `${calendar.busiestDay.weekday}, ${formatDay(calendar.busiestDay.date)}`,
    },
    calendar.longestStreak.length > 1 && {
      id: 'longest-streak',
      title: 'Longest streak',
      value: calendar.longestStreak.length,
      unit: 'days',
      caption: `${formatDay(calendar.longestStreak.start)} → ${formatDay(calendar.longestStreak.end)}`,
    },
    calendar.busiestMonth && {
      id: 'busiest-month',
      title: 'Peak season',
      value: calendar.busiestMonth.name,
      caption: `${fmt(calendar.busiestMonth.total)} contributions — and ${calendar.busiestWeekday.name}s were your day`,
    },
    languages.favourite && {
      id: 'top-language',
      title: 'Your language of the year',
      value: languages.favourite.name,
      color: languages.favourite.color,
      caption: `${languages.favourite.percent}% of the code you worked on${languages.count > 1 ? `, out of ${languages.count} languages` : ''}`,
    },
    repositories.top[0] && {
      id: 'top-repository',
      title: 'Where you lived',
      value: repositories.top[0].nameWithOwner,
      caption: `${fmt(repositories.top[0].commits)} ${plural(repositories.top[0].commits, 'commit')}`,
    },
    commitClock && {
      id: 'commit-clock',
      title: `You're ${/^[aeiou]/i.test(commitClock.persona) ? 'an' : 'a'} ${commitClock.persona}`,
      value: `${Math.round(commitClock.dominantTimeOfDay.share * 100)}%`,
      caption: `of your commits landed ${({ early: 'in the early morning', day: 'during the day', evening: 'in the evening', night: 'late at night' })[commitClock.dominantTimeOfDay.id]} · peak hour ${commitClock.peakHour.label}`,
    },
    pullRequests && pullRequests.opened > 0 && {
      id: 'pull-requests',
      title: 'Pull requests',
      value: pullRequests.merged,
      unit: 'merged',
      caption: `${fmt(pullRequests.opened)} opened, ${Math.round(pullRequests.mergeRate * 100)}% merged`,
    },
    reviews.total > 0 && {
      id: 'reviews',
      title: 'Reviews given',
      value: reviews.total,
      unit: plural(reviews.total, 'review'),
      caption: `across ${fmt(reviews.repositories)} ${plural(reviews.repositories, 'repository', 'repositories')}`,
    },
    repositories.created.count > 0 && {
      id: 'new-repositories',
      title: 'Fresh starts',
      value: repositories.created.count,
      unit: plural(repositories.created.count, 'new repository', 'new repositories'),
      caption: repositories.created.starsEarned ? `earning ${fmt(repositories.created.starsEarned)} ${plural(repositories.created.starsEarned, 'star')}` : 'new ideas, new repos',
    },
    stars && stars.given > 0 && {
      id: 'stars-given',
      title: 'Stars you handed out',
      value: stars.given,
      unit: plural(stars.given, 'star'),
      caption: stars.topLanguages[0] ? `mostly ${stars.topLanguages[0].name} projects` : 'spreading the love',
    },
    {
      id: 'archetype',
      title: 'Your developer archetype',
      value: persona.archetype.title,
      caption: persona.archetype.description,
    },
    persona.badges.length > 0 && {
      id: 'badges',
      title: 'Badges earned',
      value: persona.badges.length,
      unit: plural(persona.badges.length, 'badge'),
      caption: persona.badges.map((b) => b.title).join(' · '),
    },
  ];

  return slides.filter(Boolean);
}

module.exports = { buildSlides };
