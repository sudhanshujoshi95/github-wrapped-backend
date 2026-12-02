'use strict';

const { WEEKDAYS, formatHour, ratio, tally } = require('./util');

const STOPWORDS = new Set(('the and for with from into that this your you are was were has have had not but '
  + 'add adds added update updates updated use using via when then than also more some all any '
  + 'merge merged branch pull request main master origin wip').split(' '));

// Parts of the day, by local hour. Late night wraps past midnight (22:00–04:59).
const BUCKETS = [
  { id: 'early', label: 'Early morning', hours: [5, 6, 7, 8], persona: 'Early Bird' },
  { id: 'day', label: 'Daytime', hours: [9, 10, 11, 12, 13, 14, 15, 16], persona: 'Daytime Coder' },
  { id: 'evening', label: 'Evening', hours: [17, 18, 19, 20, 21], persona: 'Evening Hacker' },
  { id: 'night', label: 'Late night', hours: [22, 23, 0, 1, 2, 3, 4], persona: 'Night Owl' },
];
const bucketOf = (hour) => BUCKETS.find((b) => b.hours.includes(hour));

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
  let commits = sample.flatMap((r) => r.commits.map((c) => ({ ...c, repository: r.nameWithOwner })));
  // Commits made on github.com (web merges, edits) are stamped in UTC, not the author's own
  // time zone. With an explicit time zone every timestamp converts correctly; without one we
  // rely on each commit's own offset, so leave the web-made ones out.
  if (!timeZone) commits = commits.filter((c) => !c.committedViaWeb);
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
  const timeOfDay = BUCKETS.map((b) => {
    const count = b.hours.reduce((a, h) => a + hourly[h], 0);
    return { id: b.id, label: b.label, count, share: ratio(count, counted) };
  });
  // One source of truth for the persona, the "% landed in the …" line and the highlighted
  // hour: the busiest 3-hour stretch of the day. (Comparing whole buckets and single hours
  // separately produced things like "Early Bird" with a peak at 12 PM.)
  const around = (h) => hourly[(h + 23) % 24] + hourly[h] + hourly[(h + 1) % 24];
  const center = hourly.reduce((best, _, h) => (around(h) > around(best) ? h : best), 0);
  const persona = bucketOf(center);
  const topBucket = timeOfDay.find((b) => b.id === persona.id);
  const peakHour = persona.hours.reduce((best, h) => (hourly[h] > hourly[best] ? h : best), persona.hours[0]);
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
    persona: persona.persona,
    messages: {
      averageLength: headlines.length ? Math.round(headlines.reduce((sum, h) => sum + h.length, 0) / headlines.length) : 0,
      fixCommits: headlines.filter((h) => /\bfix(e[sd]|ing)?\b/i.test(h)).length,
      topWords: tally(words, (w) => w).slice(0, 5).map(({ key, count }) => ({ word: key, count })),
    },
  };
}

module.exports = { analyzeCommitClock, localTime };
