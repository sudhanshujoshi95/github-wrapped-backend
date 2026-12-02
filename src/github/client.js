'use strict';

const { GitHubError } = require('../lib/errors');

const GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql';

/**
 * Thin GraphQL client. All user input goes in `variables`, never into the query text.
 * GitHub failures are mapped to GitHubError with the HTTP status this API should return.
 */
function createGitHubClient({ fetchImpl = globalThis.fetch, timeoutMs = 20_000, logger = console } = {}) {
  // GitHub's GraphQL API returns occasional 502/503s on heavy queries; one retry clears most.
  async function request(query, variables, token, opts = {}) {
    try {
      return await graphqlOnce(query, variables, token, opts);
    } catch (err) {
      if (err.code !== 'github_unavailable') throw err;
      return graphqlOnce(query, variables, token, opts);
    }
  }

  const graphql = async (query, variables, token, opts) => (await request(query, variables, token, opts)).data;

  /**
   * Same as graphql(), plus the scopes the token was granted (from X-OAuth-Scopes).
   * `scopes` is null for tokens that don't report them (fine-grained PATs, GitHub App tokens).
   */
  async function graphqlWithScopes(query, variables, token, opts) {
    const { data, headers } = await request(query, variables, token, opts);
    const header = headers.get('x-oauth-scopes');
    const scopes = header === null ? null : header.split(',').map((s) => s.trim()).filter(Boolean);
    return { data, scopes };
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
    return { data: body.data, headers: res.headers };
  }

  /** Minimal REST GET (JSON) for the few things GraphQL doesn't expose. */
  async function rest(path, token, { timeout = 10_000 } = {}) {
    let res;
    try {
      res = await fetchImpl(`https://api.github.com${path}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'github-wrapped-backend',
        },
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new GitHubError(502, 'github_unreachable', 'Could not reach GitHub.');
    }
    if (res.status === 401) throw new GitHubError(401, 'bad_credentials', 'GitHub rejected the access token.');
    if (!res.ok) throw new GitHubError(502, 'github_error', `GitHub returned HTTP ${res.status}.`);
    return res.json();
  }

  return { graphql, graphqlWithScopes, rest };
}

module.exports = { createGitHubClient, GITHUB_GRAPHQL_URL };
