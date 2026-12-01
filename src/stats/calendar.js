'use strict';

const { WEEKDAYS, MONTHS, round, ratio } = require('./util');

const DAY_MS = 86_400_000;
const nextDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

/** Longest run of days matching `predicate`, as { length, start, end }. */
function longestRun(days, predicate) {
  let best = { length: 0, start: null, end: null };
  let length = 0;
  let start = null;
  let prev = null;
  for (const day of days) {
    const contiguous = prev !== null && nextDay(prev) === day.date;
    if (predicate(day)) {
      if (!contiguous || length === 0) {
        length = 0;
        start = day.date;
      }
      length += 1;
      if (length > best.length) best = { length, start, end: day.date };
    } else {
      length = 0;
    }
    prev = day.date;
  }
  return best;
}

/**
 * Streak still alive at the end of the range. If the last day has no contributions yet it is
 * treated as "today, not over", so the streak counts from the day before.
 */
function trailingStreak(days) {
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i -= 1;
  let length = 0;
  while (i >= 0 && days[i].count > 0) {
    length += 1;
    i -= 1;
  }
  return length;
}

/**
 * @param calendar GitHub contributionCalendar
 * @param opts.year  calendar year being wrapped
 * @param opts.lastDate  'YYYY-MM-DD', the last day to count (today for the current year)
 * @param opts.isCurrentYear  whether a "current streak" is meaningful
 */
function analyzeCalendar(calendar, { year, lastDate, isCurrentYear }) {
  const prefix = `${year}-`;
  const days = [];
  const weekTotals = [];
  for (const week of calendar?.weeks ?? []) {
    let total = 0;
    let start = null;
    let end = null;
    for (const d of week.contributionDays) {
      if (!d.date.startsWith(prefix) || d.date > lastDate) continue;
      days.push({ date: d.date, count: d.contributionCount, weekday: d.weekday });
      total += d.contributionCount;
      start = start ?? d.date;
      end = d.date;
    }
    if (start) weekTotals.push({ start, end, total });
  }
  days.sort((a, b) => (a.date < b.date ? -1 : 1));

  const byWeekday = Array(7).fill(0);
  const byMonth = Array(12).fill(0);
  let total = 0;
  let activeDays = 0;
  let busiest = null;
  for (const day of days) {
    total += day.count;
    if (day.count > 0) activeDays += 1;
    byWeekday[day.weekday] += day.count;
    byMonth[Number(day.date.slice(5, 7)) - 1] += day.count;
    if (day.count > (busiest?.count ?? 0)) busiest = day;
  }

  const maxIndex = (arr) => arr.reduce((best, v, i) => (v > arr[best] ? i : best), 0);
  const topWeekday = maxIndex(byWeekday);
  const topMonth = maxIndex(byMonth);
  const bestWeek = weekTotals.reduce((best, w) => (w.total > (best?.total ?? 0) ? w : best), null);
  const weekend = byWeekday[0] + byWeekday[6];

  return {
    totalContributions: total,
    activeDays,
    daysCounted: days.length,
    activeDayRatio: ratio(activeDays, days.length),
    averagePerActiveDay: activeDays ? round(total / activeDays) : 0,
    busiestDay: busiest
      ? { date: busiest.date, count: busiest.count, weekday: WEEKDAYS[busiest.weekday] }
      : null,
    busiestWeek: bestWeek,
    busiestWeekday: total ? { name: WEEKDAYS[topWeekday], total: byWeekday[topWeekday] } : null,
    busiestMonth: total ? { name: MONTHS[topMonth], total: byMonth[topMonth] } : null,
    byWeekday: WEEKDAYS.map((name, i) => ({ name, total: byWeekday[i] })),
    byMonth: MONTHS.map((name, i) => ({ name, total: byMonth[i] })),
    weekendShare: ratio(weekend, total),
    longestStreak: longestRun(days, (d) => d.count > 0),
    currentStreak: isCurrentYear ? trailingStreak(days) : null,
    longestBreak: activeDays ? longestRun(days, (d) => d.count === 0) : null,
    heatmap: days.map(({ date, count }) => ({ date, count })),
  };
}

module.exports = { analyzeCalendar, longestRun, trailingStreak };
