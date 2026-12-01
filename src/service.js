'use strict';

const crypto = require('node:crypto');
const { fetchWrappedData } = require('./github/fetchWrapped');
const { VIEWER_QUERY } = require('./github/queries');
const { buildWrapped } = require('./stats');
const { createCache } = require('./lib/cache');
const { yearRange } = require('./lib/validate');
const { HttpError } = require('./lib/errors');

const tokenKey = (token) => crypto.createHash('sha256').update(token).digest('hex').slice(0, 32);

/**
 * Fetches (with caching) and builds Wrapped data in two modes:
 *  - public: any username, using the server's token (public activity only)
 *  - authenticated: the caller's own GitHub token, so private contributions can be included
 */
function createWrappedService({
  client, serverToken, cache = createCache(), now = () => new Date(), logger = console, pageFetch = globalThis.fetch,
}) {
  async function load(cacheKey, login, token, year, { publicCalendar = false } = {}) {
    const range = yearRange(year, now());
    const raw = await cache.wrap(cacheKey, () => fetchWrappedData(client, { login, token, range, logger, publicCalendar, pageFetch }));
    return { raw, range };
  }

  async function getPublic(username, { year, timeZone = null }) {
    let loaded;
    try {
      // Public lookups also read the profile calendar, which counts shared private work that
      // the API hides from the server's token.
      loaded = await load(`public:${username.toLowerCase()}:${year}`, username, serverToken, year, { publicCalendar: true });
    } catch (err) {
      if (err.code === 'bad_credentials') {
        logger.error('The server GITHUB_ACCESS_TOKEN was rejected by GitHub. Rotate it.');
        throw new HttpError(502, 'server_token_invalid', 'The server is not able to talk to GitHub right now.');
      }
      throw err;
    }
    const wrapped = buildWrapped(loaded.raw, { year, range: loaded.range, timeZone, mode: 'public', now: now() });
    return { wrapped, raw: loaded.raw };
  }

  async function getForViewer(userToken, { year, timeZone = null }) {
    const key = tokenKey(userToken);
    let viewer;
    try {
      viewer = await cache.wrap(`viewer-login:${key}`, () => client.graphqlWithScopes(VIEWER_QUERY, {}, userToken));
    } catch (err) {
      if (err.code === 'bad_credentials') {
        throw new HttpError(401, 'invalid_token', 'Your GitHub token is invalid or expired. Sign in again.');
      }
      throw err;
    }
    const login = viewer.data.viewer.login;
    const access = {
      scopes: viewer.scopes,
      // null = the token doesn't report scopes (e.g. a fine-grained token), so we can't tell.
      privateRepoAccess: viewer.scopes ? viewer.scopes.includes('repo') : null,
    };
    const loaded = await load(`viewer:${key}:${year}`, login, userToken, year);
    const wrapped = buildWrapped(loaded.raw, {
      year, range: loaded.range, timeZone, mode: 'authenticated', access, now: now(),
    });
    return { wrapped, raw: loaded.raw };
  }

  return { getPublic, getForViewer };
}

module.exports = { createWrappedService };
