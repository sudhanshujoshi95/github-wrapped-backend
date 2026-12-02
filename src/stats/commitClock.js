'use strict';

const { WEEKDAYS, formatHour, ratio, tally } = require('./util');

const STOPWORDS = new Set(('the and for with from into that this your you are was were has have had not but '
  + 'add adds added update updates updated use using via when then than also more some all any '
  + 'merge merged branch pull request main master origin wip').split(' '));

const BUCKETS = [
  { id: 'night', label: 'Night', from: 0, to: 5, persona: 'Night Owl' },
  { id: 'morning', label: 'Morning', from: 6, to: 11, persona: 'Early Bird' },
  { id: 'afternoon', label: 'Afternoon', from: 12, to: 17, persona: 'Daytime Coder' },
  { id: 'evening', label: 'Evening', from: 18, to: 23, persona: 'Evening Hacker' },
];

/**
 * GitHub's GitTimestamp keeps the author's own UTC offset ("2026-03-04T23:10:00+05:30"),
 * so without an explicit tz we read the clock the author actually saw.
 */
function localTime(timestamp, timeZone) {
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hour: 'numeric', hourCycle: 'h23', weekday: 'long',
    }).formatToParts(new Date(timestamp));
    const get = (type) => parts.find((p) => p.type === type)?.value;
    return { hour: Number(get('hour')), weekday: WEEKDAYS.indexOf(get('weekday')) };
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):/.exec(timestamp);
  if (!m) return null;
  const weekday = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  return { hour: Number(m[4]), weekday };
}

function analyzeCommitClock(sample, { timeZone = null } = {}) {
  if (!sample) return null;
  const commits = sample.flatMap((r) => r.commits.map((c) => ({ ...c, repository: r.nameWithOwner })));
  if (!commits.length) return null;

  const hourly = Array(24).fill(0);
  const weekdays = Array(7).fill(0);
  for (const c of commits) {
    const t = localTime(c.authoredDate, timeZone);
    if (!t) continue;
    hourly[t.hour] += 1;
    if (t.weekday >= 0) weekdays[t.weekday] += 1;
  }

  const counted = hourly.reduce((a, b) => a + b, 0);
  const peakHour = hourly.reduce((best, v, i) => (v > hourly[best] ? i : best), 0);
  const timeOfDay = BUCKETS.map((b) => {
    const count = hourly.slice(b.from, b.to + 1).reduce((a, v) => a + v, 0);
    return { id: b.id, label: b.label, count, share: ratio(count, counted) };
  });
  const topBucket = timeOfDay.reduce((best, b) => (b.count > best.count ? b : best));
  const topWeekday = weekdays.reduce((best, v, i) => (v > weekdays[best] ? i : best), 0);

  // Auto-generated merge messages ("Merge pull request #12 from org/branch") would make the
  // org name everyone's favourite word, so word stats only use commits people actually wrote.
  const MERGE = /^Merge (pull request|branch|remote-tracking branch|tag)\b/i;
  const headlines = commits.map((c) => c.messageHeadline || '').filter((h) => !MERGE.test(h));
  const words = headlines.flatMap((h) => h.toLowerCase().match(/[a-z][a-z'-]{2,}/g) || [])
    .filter((w) => !STOPWORDS.has(w));

  return {
    basis: 'sample',
    timeZone: timeZone ?? 'author-local',
    commitsAnalyzed: commits.length,
    repositoriesSampled: sample.filter((r) => r.commits.length).length,
    hourly,
    peakHour: { hour: peakHour, label: formatHour(peakHour), commits: hourly[peakHour] },
    favouriteCommitDay: WEEKDAYS[topWeekday],
    timeOfDay,
    dominantTimeOfDay: topBucket,
    persona: BUCKETS.find((b) => b.id === topBucket.id).persona,
    messages: {
      averageLength: headlines.length ? Math.round(headlines.reduce((sum, h) => sum + h.length, 0) / headlines.length) : 0,
      fixCommits: headlines.filter((h) => /\bfix(e[sd]|ing)?\b/i.test(h)).length,
      topWords: tally(words, (w) => w).slice(0, 5).map(({ key, count }) => ({ word: key, count })),
    },
  };
}

module.exports = { analyzeCommitClock, localTime };
