'use strict';

const { GitHubError } = require('../lib/errors');

const GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql';

/**
 * Thin GraphQL client. All user input goes in `variables`, never into the query text.
 * GitHub failures are mapped to GitHubError with the HTTP status this API should return.
 */
function createGitHubClient({ fetchImpl = globalThis.fetch, timeoutMs = 20_000, logger = console } = {}) {
  // GitHub's GraphQL API returns occasional 502/503s on heavy queries; one retry clears most.
  async function graphql(query, variables, token, opts = {}) {
    try {
      return await graphqlOnce(query, variables, token, opts);
    } catch (err) {
      if (err.code !== 'github_unavailable') throw err;
      return graphqlOnce(query, variables, token, opts);
    }
  }

  async function graphqlOnce(query, variables, token, { timeout = timeoutMs } = {}) {
    let res;
    try {
      res = await fetchImpl(GITHUB_GRAPHQL_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'github-wrapped-backend',
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new GitHubError(504, 'github_timeout', 'GitHub took too long to respond. Try again shortly.');
      }
      throw new GitHubError(502, 'github_unreachable', 'Could not reach GitHub.');
    }

    if (res.status === 401) {
      throw new GitHubError(401, 'bad_credentials', 'GitHub rejected the access token.');
    }
    if (res.status === 403 || res.status === 429) {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      throw new GitHubError(429, 'github_rate_limited', 'GitHub rate limit reached. Try again later.',
        Number.isFinite(reset) && reset > 0 ? { resetAt: new Date(reset * 1000).toISOString() } : undefined);
    }
    if (res.status === 502 || res.status === 503) {
      throw new GitHubError(502, 'github_unavailable', `GitHub returned HTTP ${res.status}.`);
    }
    if (!res.ok) {
      throw new GitHubError(502, 'github_error', `GitHub returned HTTP ${res.status}.`);
    }

    const body = await res.json();
    const errors = body.errors || [];
    if (errors.length) {
      const topLevelNotFound = errors.find(
        (e) => e.type === 'NOT_FOUND' && ['user', 'viewer'].includes(e.path?.[0]),
      );
      if (topLevelNotFound) {
        throw new GitHubError(404, 'user_not_found', 'No GitHub user with that username.');
      }
      if (errors.some((e) => e.type === 'RATE_LIMITED')) {
        throw new GitHubError(429, 'github_rate_limited', 'GitHub rate limit reached. Try again later.');
      }
      if (!body.data) {
        logger.error('GitHub GraphQL error:', errors.map((e) => e.type || e.message).join('; '));
        throw new GitHubError(502, 'github_error', 'GitHub could not answer the query.');
      }
      // Partial data (e.g. one sampled repo is gone) is still usable.
      logger.warn('GitHub GraphQL partial errors:', errors.map((e) => e.type || 'UNKNOWN').join(', '));
    }
    return body.data;
  }

  return { graphql };
}

module.exports = { createGitHubClient, GITHUB_GRAPHQL_URL };
