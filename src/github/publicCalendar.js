'use strict';

/**
 * The contribution calendar exactly as GitHub shows it to any visitor of a profile
 * (https://github.com/users/<login>/contributions).
 *
 * Why: when a user shares private contributions on their profile, the web page counts all of
 * them, but the GraphQL API can hide many of them from a third-party token (typically work in
 * organisations that restrict OAuth apps). Reading the public page makes public lookups match
 * what people see on GitHub. It is HTML, not an official API, so callers must treat any
 * failure as "not available" and fall back to GraphQL.
 */

const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
};

/** Parses the calendar HTML into [{ date, count }] sorted by date. Throws if nothing is found. */
function parseContributionCalendar(html) {
  const idToDate = new Map();
  for (const [tag] of html.matchAll(/<td\b[^>]*>/g)) {
    const date = attr(tag, 'data-date');
    const id = attr(tag, 'id');
    if (date && id && /^\d{4}-\d{2}-\d{2}$/.test(date)) idToDate.set(id, date);
  }

  const days = [];
  for (const [, tag, text] of html.matchAll(/(<tool-tip\b[^>]*>)([^<]*)<\/tool-tip>/g)) {
    const date = idToDate.get(attr(tag, 'for'));
    if (!date) continue;
    const label = text.trim();
    const n = /^([\d,]+)\s+contributions?\b/.exec(label);
    if (n) days.push({ date, count: Number(n[1].replace(/,/g, '')) });
    else if (/^No contributions\b/.test(label)) days.push({ date, count: 0 });
  }

  if (!days.length) throw new Error('No contribution days found in calendar HTML');
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  return { days, total: days.reduce((sum, d) => sum + d.count, 0) };
}

async function fetchPublicCalendar(login, range, { fetchImpl = globalThis.fetch, timeoutMs = 8_000 } = {}) {
  const url = `https://github.com/users/${encodeURIComponent(login)}/contributions?from=${range.fromDate}&to=${range.toDate}`;
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': 'github-wrapped-backend', Accept: 'text/html' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Calendar page returned HTTP ${res.status}`);
  return parseContributionCalendar(await res.text());
}

/** Rebuilds a GraphQL-shaped contributionCalendar ({ weeks: [{ contributionDays }] }) from days. */
function toContributionCalendar(days) {
  const weeks = [];
  let week = [];
  for (const d of days) {
    const weekday = new Date(`${d.date}T00:00:00Z`).getUTCDay();
    if (weekday === 0 && week.length) {
      weeks.push({ contributionDays: week });
      week = [];
    }
    week.push({ date: d.date, contributionCount: d.count, weekday });
  }
  if (week.length) weeks.push({ contributionDays: week });
  return { totalContributions: days.reduce((sum, d) => sum + d.count, 0), weeks };
}

module.exports = { parseContributionCalendar, fetchPublicCalendar, toContributionCalendar };
