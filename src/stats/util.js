'use strict';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

const round = (n, digits = 1) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

const ratio = (part, whole) => (whole > 0 ? round(part / whole, 3) : 0);

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Counts items by key and returns [{ key, count }] sorted descending. */
const tally = (items, keyFn) => {
  const counts = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
};

const ownerOf = (nameWithOwner) => String(nameWithOwner || '').split('/')[0].toLowerCase();

/** "2026-03-04" -> "March 4" without local-time drift. */
const formatDay = (isoDate) => {
  const [, m, d] = isoDate.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}`;
};

const formatHour = (hour) => {
  if (hour === null || hour === undefined) return null;
  const suffix = hour < 12 ? 'AM' : 'PM';
  return `${hour % 12 === 0 ? 12 : hour % 12} ${suffix}`;
};

module.exports = { WEEKDAYS, MONTHS, round, ratio, median, tally, ownerOf, formatDay, formatHour };
