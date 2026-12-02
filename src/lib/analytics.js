'use strict';

const crypto = require('node:crypto');

/**
 * Usage counters in Redis (Upstash, via its REST API, so no extra dependency).
 *
 * Privacy: GitHub usernames are never stored. Unique counts use a salted SHA-256 of the
 * lower-cased login, so we can tell "same person again" without keeping who it was.
 *
 * When Redis isn't configured, every call is a no-op and stats read as unavailable.
 */

const KEY = 'gw'; // key prefix
const SHARE_CHANNELS = ['system', 'download', 'copy', 'x', 'whatsapp', 'linkedin'];
const SHARE_THEMES = [
  'github-dark', 'github-dimmed', 'github-light', 'github-blue', 'github-halloween', // GitHub-style cards
  'receipt', 'midnight', 'sunny', 'coral', 'mint', // poster cards
];
const SHARE_FORMATS = ['story', 'post'];

function createAnalytics({ url, token, salt = '', fetchImpl = globalThis.fetch, logger = console, now = () => new Date() } = {}) {
  const enabled = Boolean(url && token);
  const hash = (login) => crypto.createHash('sha256').update(`${salt}:${String(login).toLowerCase()}`).digest('hex').slice(0, 32);
  const day = () => now().toISOString().slice(0, 10);

  /** Runs Redis commands in one round trip. Never throws: analytics must not break the app. */
  async function pipeline(commands, { timeout = 1500 } = {}) {
    if (!enabled || !commands.length) return null;
    try {
      const res = await fetchImpl(`${url.replace(/\/$/, '')}/pipeline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(commands),
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()).map((r) => r.result);
    } catch (err) {
      logger.warn(`analytics unavailable: ${err.message}`);
      return null;
    }
  }

  /** Someone opened a Wrapped story. */
  function recordWrapped({ login, year, mode }) {
    const h = hash(login);
    const cmds = [
      ['INCR', `${KEY}:wrapped:total`],
      ['INCR', `${KEY}:wrapped:year:${year}`],
      ['INCR', `${KEY}:wrapped:day:${day()}`],
      ['SADD', `${KEY}:profiles`, h],
      ['SADD', `${KEY}:profiles:${year}`, h],
    ];
    if (mode === 'authenticated') {
      cmds.push(['INCR', `${KEY}:wrapped:signedin`], ['SADD', `${KEY}:signedin`, h]);
    }
    return pipeline(cmds);
  }

  /** Someone shared (or downloaded) their card. */
  function recordShare({ login, channel, theme, format }) {
    return pipeline([
      ['INCR', `${KEY}:shares:total`],
      ['INCR', `${KEY}:shares:day:${day()}`],
      ['HINCRBY', `${KEY}:shares:channel`, channel, 1],
      ['HINCRBY', `${KEY}:shares:theme`, theme, 1],
      ['HINCRBY', `${KEY}:shares:format`, format, 1],
      ['SADD', `${KEY}:sharers`, hash(login)],
    ]);
  }

  const toNumber = (v) => Number(v ?? 0) || 0;
  const pairs = (arr) => {
    const out = {};
    for (let i = 0; i < (arr ?? []).length; i += 2) out[arr[i]] = toNumber(arr[i + 1]);
    return out;
  };

  /** Headline numbers, safe to show publicly. */
  async function publicSummary() {
    const r = await pipeline([['GET', `${KEY}:wrapped:total`], ['SCARD', `${KEY}:profiles`], ['GET', `${KEY}:shares:total`]]);
    if (!r) return null;
    return { wrapped: toNumber(r[0]), developers: toNumber(r[1]), shares: toNumber(r[2]) };
  }

  /** Everything, for the owner: totals, uniques, channels and the last 14 days. */
  async function fullReport({ years = [] } = {}) {
    const days = Array.from({ length: 14 }, (_, i) => new Date(now().getTime() - i * 86_400_000).toISOString().slice(0, 10));
    const cmds = [
      ['GET', `${KEY}:wrapped:total`],
      ['SCARD', `${KEY}:profiles`],
      ['GET', `${KEY}:wrapped:signedin`],
      ['SCARD', `${KEY}:signedin`],
      ['GET', `${KEY}:shares:total`],
      ['SCARD', `${KEY}:sharers`],
      ['HGETALL', `${KEY}:shares:channel`],
      ['HGETALL', `${KEY}:shares:theme`],
      ['HGETALL', `${KEY}:shares:format`],
      ...years.flatMap((y) => [['GET', `${KEY}:wrapped:year:${y}`], ['SCARD', `${KEY}:profiles:${y}`]]),
      ...days.flatMap((d) => [['GET', `${KEY}:wrapped:day:${d}`], ['GET', `${KEY}:shares:day:${d}`]]),
    ];
    const r = await pipeline(cmds, { timeout: 3000 });
    if (!r) return null;
    let i = 9;
    const byYear = {};
    for (const y of years) { byYear[y] = { wrapped: toNumber(r[i]), developers: toNumber(r[i + 1]) }; i += 2; }
    const daily = days.map((d) => { const row = { date: d, wrapped: toNumber(r[i]), shares: toNumber(r[i + 1]) }; i += 2; return row; });
    const wrapped = toNumber(r[0]);
    const developers = toNumber(r[1]);
    const sharers = toNumber(r[5]);
    return {
      wrapped: { total: wrapped, uniqueDevelopers: developers, signedInViews: toNumber(r[2]), uniqueSignedInUsers: toNumber(r[3]), byYear },
      shares: {
        total: toNumber(r[4]),
        uniqueSharers: sharers,
        shareRate: developers ? Math.round((sharers / developers) * 1000) / 10 : 0, // % of developers who shared
        byChannel: pairs(r[6]),
        byTheme: pairs(r[7]),
        byFormat: pairs(r[8]),
      },
      last14Days: daily,
    };
  }

  return { enabled, recordWrapped, recordShare, publicSummary, fullReport };
}

module.exports = { createAnalytics, SHARE_CHANNELS, SHARE_THEMES, SHARE_FORMATS };
