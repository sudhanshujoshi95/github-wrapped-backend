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
  async function load(cacheKey, login, token, year, { publicCalendar = false, discoverPrivate = false } = {}) {
    const range = yearRange(year, now());
    const raw = await cache.wrap(cacheKey, () => fetchWrappedData(client, { login, token, range, logger, publicCalendar, pageFetch, discoverPrivate }));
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
    const access = await describeAccess(userToken, viewer.scopes, key);
    // Signed in: the token can read the user's private repos, so recover hidden private work.
    const loaded = await load(`viewer:${key}:${year}`, login, userToken, year, { discoverPrivate: true });
    const wrapped = buildWrapped(loaded.raw, {
      year, range: loaded.range, timeZone, mode: 'authenticated', access, now: now(),
    });
    return { wrapped, raw: loaded.raw };
  }

  /**
   * What the signed-in token can see.
   *  - OAuth App tokens report scopes; private repo details need `repo`.
   *  - GitHub App user tokens (ghu_…) have no scopes; they see private repos only on accounts
   *    and organisations where the app is installed, so list those installations.
   */
  async function describeAccess(userToken, scopes, key) {
    // GitHub App user tokens (ghu_…) send an empty X-OAuth-Scopes header, so check the type first.
    if (!userToken.startsWith('ghu_')) {
      if (scopes) return { type: 'oauth-app', scopes, privateRepoAccess: scopes.includes('repo') };
      return { type: 'unknown', scopes: null, privateRepoAccess: null };
    }
    let installations = null;
    try {
      const data = await cache.wrap(`installations:${key}`, () => client.rest('/user/installations?per_page=100', userToken));
      installations = (data.installations ?? []).map((i) => ({
        account: i.account?.login ?? null,
        accountType: i.account?.type ?? null,
        repositorySelection: i.repository_selection ?? null,
      }));
    } catch (err) {
      if (err.code === 'bad_credentials') throw new HttpError(401, 'invalid_token', 'Your GitHub sign-in expired. Sign in again.');
      logger.warn(`Could not list GitHub App installations: ${err.code}`);
    }
    return {
      type: 'github-app',
      scopes: null,
      privateRepoAccess: installations ? installations.length > 0 : null,
      installations,
    };
  }

  return { getPublic, getForViewer };
}

module.exports = { createWrappedService };
