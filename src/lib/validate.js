'use strict';

const { HttpError } = require('./errors');

// GitHub logins: 1-39 chars, alphanumeric or single hyphens, no leading/trailing hyphen.
const USERNAME_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
const FIRST_YEAR = 2008; // GitHub launched in 2008

function parseUsername(raw) {
  const username = String(raw ?? '').trim();
  if (!USERNAME_RE.test(username)) {
    throw new HttpError(400, 'invalid_username', 'That is not a valid GitHub username.');
  }
  return username;
}

/** Wrapped season: December shows the current year, otherwise the year that just ended. */
function defaultYear(now = new Date()) {
  const year = now.getUTCFullYear();
  return now.getUTCMonth() === 11 ? year : year - 1;
}

function parseYear(raw, now = new Date()) {
  if (raw === undefined || raw === '') return defaultYear(now);
  const year = Number(raw);
  const max = now.getUTCFullYear();
  if (!Number.isInteger(year) || year < FIRST_YEAR || year > max) {
    throw new HttpError(400, 'invalid_year', `year must be a whole number between ${FIRST_YEAR} and ${max}.`);
  }
  return year;
}

/** Returns a valid IANA time zone, or null when none was asked for. */
function parseTimeZone(raw) {
  if (raw === undefined || raw === '') return null;
  const tz = String(raw);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    throw new HttpError(400, 'invalid_tz', 'tz must be an IANA time zone such as "Asia/Kolkata".');
  }
}

/** The UTC window GitHub is asked about: the whole year, cut off at "now" for the current year. */
function yearRange(year, now = new Date()) {
  const from = new Date(Date.UTC(year, 0, 1));
  const end = new Date(Date.UTC(year, 11, 31, 23, 59, 59));
  const to = end > now ? now : end;
  // Calendar days are dated in the user's own time zone, so for time zones ahead of UTC "today"
  // can already be tomorrow's UTC date. Allow one extra day (never past Dec 31).
  const lastDay = new Date(Math.min(to.getTime() + 86_400_000, end.getTime()));
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    fromDate: from.toISOString().slice(0, 10),
    toDate: to.toISOString().slice(0, 10),
    lastCalendarDate: lastDay.toISOString().slice(0, 10),
    isCurrentYear: year === now.getUTCFullYear(),
  };
}

module.exports = { parseUsername, parseYear, parseTimeZone, defaultYear, yearRange, FIRST_YEAR };
