'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rawWrapped } = require('./fixtures');
const { createApp } = require('../src/app');
const { createWrappedService } = require('../src/service');
const { createGitHubClient } = require('../src/github/client');
const { createCache } = require('../src/lib/cache');
const { loadConfig } = require('../src/config');

const silent = { log() {}, warn() {}, error() {} };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * Fake GitHub GraphQL endpoint: answers by operation name from a fixture and records calls.
 */
function fakeGitHub({ year = 2025, userExists = true, rejectTokens = [] } = {}) {
  const raw = rawWrapped({ year });
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const token = init.headers.Authorization.replace('Bearer ', '');
    const op = /query (\w+)/.exec(body.query)[1];
    calls.push({ op, variables: body.variables, token, query: body.query });
    if (rejectTokens.includes(token)) return json({ message: 'Bad credentials' }, 401);

    switch (op) {
      case 'Viewer': return json({ data: { viewer: { login: 'octocat' } } });
      case 'Profile':
      case 'RepoContributions':
      case 'TopRepos':
        if (!userExists) return json({ data: { user: null }, errors: [{ type: 'NOT_FOUND', path: ['user'], message: 'nope' }] });
        if (op === 'Profile') {
          const { commitContributionsByRepository, ...cc } = raw.user.contributionsCollection;
          return json({ data: { user: { ...raw.user, contributionsCollection: cc } } });
        }
        return json({
          data: {
            user: {
              id: raw.user.id,
              contributionsCollection: {
                commitContributionsByRepository: raw.user.contributionsCollection.commitContributionsByRepository
                  .slice(0, op === 'TopRepos' ? body.variables.count : undefined),
              },
            },
          },
        });
      case 'PullRequestSearch': {
        const [from, to] = /created:(\S+)\.\.(\S+)/.exec(body.variables.q).slice(1);
        const nodes = raw.activity.pullRequests.nodes.filter((n) => n.createdAt.slice(0, 10) >= from && n.createdAt.slice(0, 10) <= to);
        return json({ data: { search: { issueCount: nodes.length, nodes } } });
      }
      case 'SearchCount': return json({ data: { search: { issueCount: 1 } } });
      case 'IssueSearch': return json({ data: { search: { issueCount: 1, nodes: raw.activity.issues.nodes } } });
      case 'StarsGiven':
        return json({ data: { user: { starredRepositories: { pageInfo: { hasNextPage: false, endCursor: null }, edges: raw.stars.edges } } } });
      case 'CommitSample': {
        const data = {};
        raw.user.contributionsCollection.commitContributionsByRepository.forEach((c, i) => {
          data[`r${i}`] = { nameWithOwner: c.repository.nameWithOwner, defaultBranchRef: { target: { history: { nodes: i === 0 ? raw.commitSample[0].commits : [] } } } };
        });
        return json({ data });
      }
      default: throw new Error(`unexpected op ${op}`);
    }
  };
  return { fetchImpl, calls };
}

async function startServer({ github = fakeGitHub(), env = {} } = {}) {
  const config = loadConfig({ GITHUB_ACCESS_TOKEN: 'server-token', RATE_LIMIT_PER_MINUTE: '1000', ...env });
  const service = createWrappedService({
    client: createGitHubClient({ fetchImpl: github.fetchImpl, logger: silent }),
    // Never touch the real github.com in tests; default: the profile page is unavailable.
    pageFetch: github.pageFetch ?? (async () => new Response('', { status: 503 })),
    serverToken: config.githubToken,
    cache: createCache(),
    logger: silent,
    now: () => new Date('2026-12-01T00:00:00Z'),
  });
  const app = createApp({ config, service, logger: silent, fetchImpl: github.fetchImpl });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, github, close: () => new Promise((r) => server.close(r)) };
}

test('public wrapped: success, username sent as a GraphQL variable, cached', async (t) => {
  const s = await startServer();
  t.after(s.close);

  const res = await fetch(`${s.base}/api/v1/wrapped/octocat?year=2025`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /s-maxage=86400/);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const body = await res.json();
  assert.equal(body.meta.username, 'octocat');
  assert.equal(body.meta.mode, 'public');
  assert.ok(body.slides.length > 3);
  assert.ok(body.commitClock);
  assert.equal(body.pullRequests.opened, 2, 'PRs from both half-year searches are combined');

  const prSearches = s.github.calls.filter((c) => c.op === 'PullRequestSearch').map((c) => c.variables.q);
  assert.deepEqual(prSearches.sort(), [
    'author:octocat is:pr created:2025-01-01..2025-07-02',
    'author:octocat is:pr created:2025-07-03..2025-12-31',
  ]);

  assert.equal(body.languages.favourite.name, 'Go', 'repo contributions merged into the profile');
  for (const call of s.github.calls) {
    assert.equal(call.token, 'server-token');
    assert.ok(!call.query.includes('octocat'), `${call.op}: username must never be interpolated into the query`);
  }
  assert.equal(s.github.calls.find((c) => c.op === 'Profile').variables.login, 'octocat');

  const before = s.github.calls.length;
  await fetch(`${s.base}/api/v1/wrapped/OctoCat?year=2025`);
  assert.equal(s.github.calls.length, before, 'second request served from cache');
});

test('sections return only the requested part', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const body = await (await fetch(`${s.base}/api/v1/wrapped/octocat/languages?year=2025`)).json();
  assert.deepEqual(Object.keys(body).sort(), ['languages', 'meta']);
  const bad = await fetch(`${s.base}/api/v1/wrapped/octocat/nope?year=2025`);
  assert.equal(bad.status, 404);
  assert.equal((await bad.json()).error.code, 'unknown_section');
});

test('validation errors', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const cases = [
    ['/api/v1/wrapped/bad%22user', 'invalid_username'],
    ['/api/v1/wrapped/-nope', 'invalid_username'],
    ['/api/v1/wrapped/octocat?year=1999', 'invalid_year'],
    ['/api/v1/wrapped/octocat?year=2099', 'invalid_year'],
    ['/api/v1/wrapped/octocat?tz=Mars/Base', 'invalid_tz'],
  ];
  for (const [path, code] of cases) {
    const res = await fetch(s.base + path);
    assert.equal(res.status, 400, path);
    assert.equal((await res.json()).error.code, code, path);
  }
  assert.equal(s.github.calls.length, 0, 'invalid input never reaches GitHub');
});

test('unknown user is a 404, not a 500', async (t) => {
  const s = await startServer({ github: fakeGitHub({ userExists: false }) });
  t.after(s.close);
  const res = await fetch(`${s.base}/api/v1/wrapped/ghost-user-x?year=2025`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, 'user_not_found');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('/me uses the caller token, never the server token, and is not cacheable', async (t) => {
  const s = await startServer({ github: fakeGitHub({ rejectTokens: ['expired'] }) });
  t.after(s.close);

  const missing = await fetch(`${s.base}/api/v1/me/wrapped`);
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).error.code, 'missing_token');

  const res = await fetch(`${s.base}/api/v1/me/wrapped?year=2025`, { headers: { Authorization: 'Bearer user-token' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  const body = await res.json();
  assert.equal(body.meta.mode, 'authenticated');
  assert.ok(s.github.calls.every((c) => c.token === 'user-token'));

  const expired = await fetch(`${s.base}/api/v1/me/wrapped`, { headers: { Authorization: 'Bearer expired' } });
  assert.equal(expired.status, 401);
  assert.equal((await expired.json()).error.code, 'invalid_token');
});

test('rejected server token is a 502, not a 401 to the visitor', async (t) => {
  const s = await startServer({ github: fakeGitHub({ rejectTokens: ['server-token'] }) });
  t.after(s.close);
  const res = await fetch(`${s.base}/api/v1/wrapped/octocat?year=2025`);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, 'server_token_invalid');
});

test('legacy endpoint still serves the Flutter shape', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const res = await fetch(`${s.base}/github-wrapped/octocat?year=2025`);
  assert.equal(res.status, 200);
  const body = await res.json();
  for (const key of ['profileData', 'mostActiveDay', 'mostUsedLanguages', 'reposIn2024', 'mostContributedRepo', 'longestStreak']) {
    assert.ok(key in body, key);
  }
});

const OAUTH_ENV = {
  GITHUB_CLIENT_ID: 'cid',
  GITHUB_CLIENT_SECRET: 'secret',
  GITHUB_OAUTH_CALLBACK_URL: 'https://api.example/auth/github/callback',
  OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example/, http://localhost:5173',
};

function oauthGitHub() {
  const github = fakeGitHub();
  const inner = github.fetchImpl;
  github.fetchImpl = async (url, init) => (String(url).includes('login/oauth/access_token')
    ? json({ access_token: 'gho_new', scope: 'read:user' })
    : inner(url, init));
  return github;
}

test('OAuth: disabled without config', async (t) => {
  const off = await startServer();
  t.after(off.close);
  assert.equal((await fetch(`${off.base}/auth/github`, { redirect: 'manual' })).status, 404);
  assert.deepEqual((await (await fetch(`${off.base}/`)).json()).features, { signIn: false, signInType: null, installUrl: null });
});

test('OAuth: standard vs private access, redirect allowlist, state cookie enforced', async (t) => {
  const s = await startServer({ github: oauthGitHub(), env: OAUTH_ENV });
  t.after(s.close);
  assert.deepEqual((await (await fetch(`${s.base}/`)).json()).features, { signIn: true, signInType: 'oauth-app', installUrl: null });

  const start = async (query = '') => {
    const res = await fetch(`${s.base}/auth/github${query}`, { redirect: 'manual' });
    if (res.status !== 302) return { res };
    const location = new URL(res.headers.get('location'));
    return { res, location, cookie: res.headers.get('set-cookie').split(';')[0] };
  };

  const standard = await start();
  assert.equal(standard.location.origin + standard.location.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(standard.location.searchParams.get('scope'), 'read:user');
  assert.equal(standard.location.searchParams.get('prompt'), 'select_account', 'always let the user pick the GitHub account');

  const priv = await start('?private=1');
  assert.equal(priv.location.searchParams.get('scope'), 'read:user repo');

  const sneaky = await start('?scope=admin:org');
  assert.equal(sneaky.location.searchParams.get('scope'), 'read:user', 'scopes never come from the request');

  const badRedirect = await start(`?redirect=${encodeURIComponent('https://evil.example/')}`);
  assert.equal(badRedirect.res.status, 400);
  assert.equal((await badRedirect.res.json()).error.code, 'invalid_redirect');

  // Second allowed redirect, written without the trailing slash.
  const local = await start(`?redirect=${encodeURIComponent('http://localhost:5173')}`);
  const state = local.location.searchParams.get('state');
  const callback = (cookie) => fetch(`${s.base}/auth/github/callback?code=c&state=${state}`, {
    redirect: 'manual', headers: cookie ? { cookie } : {},
  });

  const forged = await callback(null);
  assert.equal(forged.headers.get('location'), 'https://app.example/#error=invalid_state');

  const ok = await callback(local.cookie);
  assert.equal(ok.headers.get('location'), 'http://localhost:5173/#access_token=gho_new&token_type=bearer&scope=read%3Auser');

  const denied = await fetch(`${s.base}/auth/github/callback?error=access_denied`, { redirect: 'manual', headers: { cookie: local.cookie } });
  assert.equal(denied.headers.get('location'), 'http://localhost:5173/#error=access_denied');
});

test('/me reports the access level and explains hidden private work', async (t) => {
  const github = fakeGitHub();
  const inner = github.fetchImpl;
  const scopesFor = { standard: 'read:user', full: 'read:user, repo' };
  github.fetchImpl = async (url, init) => {
    const res = await inner(url, init);
    const token = init.headers.Authorization.replace('Bearer ', '');
    if (scopesFor[token]) res.headers.set('x-oauth-scopes', scopesFor[token]);
    return res;
  };
  const s = await startServer({ github });
  t.after(s.close);

  const me = async (token) => (await fetch(`${s.base}/api/v1/me/wrapped?year=2025`, { headers: { Authorization: `Bearer ${token}` } })).json();

  const standard = await me('standard');
  assert.deepEqual(standard.meta.access, { type: 'oauth-app', scopes: ['read:user'], privateRepoAccess: false });
  const full = await me('full');
  assert.deepEqual(full.meta.access, { type: 'oauth-app', scopes: ['read:user', 'repo'], privateRepoAccess: true });
  const unknown = await me('fine-grained');
  assert.deepEqual(unknown.meta.access, { type: 'unknown', scopes: null, privateRepoAccess: null });

  const pub = await (await fetch(`${s.base}/api/v1/wrapped/octocat?year=2025`)).json();
  assert.equal(pub.meta.access, null);
  assert.equal(pub.privateWork.contributions, 0);
});

test('config fails fast without a GitHub token', () => {
  assert.throws(() => loadConfig({}), /GITHUB_ACCESS_TOKEN is not set/);
  assert.throws(() => loadConfig({ GITHUB_ACCESS_TOKEN: 'x', GITHUB_CLIENT_ID: 'id' }), /partially configured/);
});

test('client retries a transient GitHub 502 once, but not twice', async () => {
  let calls = 0;
  const flaky = (failures) => async () => {
    calls += 1;
    return calls <= failures ? new Response('bad gateway', { status: 502 }) : json({ data: { viewer: { login: 'x' } } });
  };
  calls = 0;
  const ok = await createGitHubClient({ fetchImpl: flaky(1), logger: silent }).graphql('query Viewer { viewer { login } }', {}, 't');
  assert.equal(ok.viewer.login, 'x');
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(
    createGitHubClient({ fetchImpl: flaky(2), logger: silent }).graphql('query Viewer { viewer { login } }', {}, 't'),
    { status: 502, code: 'github_unavailable' },
  );
});

/** Minimal stand-in for github.com/users/<login>/contributions. */
function calendarPage(counts) {
  const cells = Object.entries(counts).map(([date, n], i) =>
    `<td tabindex="0" data-date="${date}" id="day-${i}" data-level="1" class="ContributionCalendar-day"></td>`
    + `<tool-tip for="day-${i}" class="sr-only">${n === 0 ? 'No contributions' : `${n} contribution${n === 1 ? '' : 's'}`} on some day.</tool-tip>`);
  return `<table>${cells.join('')}</table>`;
}

test('public lookup: profile calendar wins when it shows more (shared private work)', async (t) => {
  const github = fakeGitHub();
  // Fixture API calendar for 2025 totals 38; the profile page shows 38 + 1,000 hidden private.
  github.pageFetch = async (url) => {
    assert.match(String(url), /^https:\/\/github\.com\/users\/octocat\/contributions\?from=2025-01-01&to=2025-12-31$/);
    return new Response(calendarPage({
      '2025-03-01': 5, '2025-03-02': 6, '2025-03-03': 7, '2025-07-04': 20, '2025-08-10': 1000, '2025-08-11': 0,
    }), { status: 200 });
  };
  const s = await startServer({ github });
  t.after(s.close);
  const body = await (await fetch(`${s.base}/api/v1/wrapped/octocat?year=2025`)).json();
  assert.equal(body.meta.calendarSource, 'profile');
  assert.equal(body.summary.totalContributions, 1038);
  assert.equal(body.calendar.busiestDay.date, '2025-08-10');
  assert.equal(body.privateWork.contributions, 1000);
  assert.equal(body.privateWork.reason, 'public_lookup');
});

test('public lookup: API calendar is kept when the profile page is unavailable or not higher', async (t) => {
  const s = await startServer(); // page fetch fails with 503
  t.after(s.close);
  const body = await (await fetch(`${s.base}/api/v1/wrapped/octocat?year=2025`)).json();
  assert.equal(body.meta.calendarSource, 'api');
  assert.equal(body.summary.totalContributions, 38);
});

const APP_ENV = {
  GITHUB_APP_CLIENT_ID: 'Iv1.app',
  GITHUB_APP_CLIENT_SECRET: 'app-secret',
  GITHUB_APP_SLUG: 'github-wrapped',
  GITHUB_OAUTH_CALLBACK_URL: 'https://api.example/auth/github/callback',
  OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example/',
};

test('GitHub App sign-in: no scopes, expiring token passed on, refresh token dropped', async (t) => {
  const github = fakeGitHub();
  const inner = github.fetchImpl;
  let exchangeBody = null;
  github.fetchImpl = async (url, init) => {
    if (String(url).includes('login/oauth/access_token')) {
      exchangeBody = JSON.parse(init.body);
      return json({ access_token: 'ghu_short', expires_in: 28800, refresh_token: 'ghr_long', refresh_token_expires_in: 15811200, scope: '' });
    }
    return inner(url, init);
  };
  // Both apps configured: the GitHub App wins.
  const s = await startServer({ github, env: { ...APP_ENV, GITHUB_CLIENT_ID: 'oauth', GITHUB_CLIENT_SECRET: 'x' } });
  t.after(s.close);

  const info = await (await fetch(`${s.base}/`)).json();
  assert.deepEqual(info.features, { signIn: true, signInType: 'github-app', installUrl: 'https://github.com/apps/github-wrapped/installations/new' });

  const start = await fetch(`${s.base}/auth/github?private=1`, { redirect: 'manual' });
  const auth = new URL(start.headers.get('location'));
  assert.equal(auth.searchParams.get('client_id'), 'Iv1.app');
  assert.equal(auth.searchParams.get('scope'), null, 'GitHub Apps take permissions from their settings, not scopes');
  assert.equal(auth.searchParams.get('prompt'), 'select_account');

  const cookie = start.headers.get('set-cookie').split(';')[0];
  const done = await fetch(`${s.base}/auth/github/callback?code=c&state=${auth.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie } });
  const location = done.headers.get('location');
  assert.equal(exchangeBody.client_id, 'Iv1.app');
  assert.match(location, /access_token=ghu_short/);
  assert.match(location, /expires_in=28800/);
  assert.doesNotMatch(location, /ghr_|refresh/, 'the long-lived refresh token never reaches the browser');
});

test('GitHub App: after installing, sign-in restarts so the new token sees the repos', async (t) => {
  const s = await startServer({ env: APP_ENV });
  t.after(s.close);
  const installed = await fetch(`${s.base}/auth/github/installed?installation_id=1&setup_action=install`, { redirect: 'manual' });
  assert.equal(installed.status, 302);
  assert.equal(installed.headers.get('location'), '/auth/github');
  // "Request user authorization during installation": GitHub hits the callback without our state.
  const viaCallback = await fetch(`${s.base}/auth/github/callback?code=c&installation_id=1&setup_action=install`, { redirect: 'manual' });
  assert.equal(viaCallback.headers.get('location'), '/auth/github');
});

test('GitHub App token: /me lists installations and explains hidden private work', async (t) => {
  const github = fakeGitHub();
  const inner = github.fetchImpl;
  github.fetchImpl = async (url, init) => {
    if (String(url).startsWith('https://api.github.com/user/installations')) {
      return json({ total_count: 1, installations: [{ account: { login: 'octocat', type: 'User' }, repository_selection: 'all' }] });
    }
    return inner(url, init);
  };
  const s = await startServer({ github });
  t.after(s.close);
  const me = await (await fetch(`${s.base}/api/v1/me/wrapped?year=2025`, { headers: { Authorization: 'Bearer ghu_token' } })).json();
  assert.deepEqual(me.meta.access, {
    type: 'github-app',
    scopes: null,
    privateRepoAccess: true,
    installations: [{ account: 'octocat', accountType: 'User', repositorySelection: 'all' }],
  });
});

test('config: GITHUB_SIGN_IN switches between the two apps', () => {
  const both = { GITHUB_ACCESS_TOKEN: 'x', ...APP_ENV, GITHUB_CLIENT_ID: 'oauth', GITHUB_CLIENT_SECRET: 'x' };
  assert.equal(loadConfig(both).oauth.type, 'github-app');
  assert.equal(loadConfig({ ...both, GITHUB_SIGN_IN: 'oauth-app' }).oauth.type, 'oauth-app');
  assert.throws(() => loadConfig({ GITHUB_ACCESS_TOKEN: 'x', GITHUB_SIGN_IN: 'github-app' }), /credentials are not set/);
  assert.throws(() => loadConfig({ GITHUB_ACCESS_TOKEN: 'x', GITHUB_APP_CLIENT_ID: 'Iv1' }), /partially configured/);
});

test('signed in: private org repos hidden by the contribution graph are read directly', async (t) => {
  const github = fakeGitHub();
  const inner = github.fetchImpl;
  const ops = [];
  github.fetchImpl = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    const op = body && /query (\w+)/.exec(body.query)?.[1];
    if (op) ops.push(op);
    if (op === 'RepoHistory') {
      assert.equal(body.variables.owner0, 'acme');
      assert.equal(body.variables.name0, 'secret-app');
      return json({ data: { r0: {
        name: 'secret-app', nameWithOwner: 'acme/secret-app', url: 'u', isPrivate: true, stargazerCount: 0, owner: { login: 'acme' },
        primaryLanguage: { name: 'C++', color: '#f34b7d' },
        languages: { totalSize: 100, edges: [{ size: 100, node: { name: 'C++', color: '#f34b7d' } }] },
        defaultBranchRef: { target: { history: { totalCount: 500 } } },
      } } });
    }
    const res = await inner(url, init);
    if (op === 'Profile') {
      const data = await res.clone().json();
      data.data.user.contributionsCollection.restrictedContributionsCount = 900; // graph hides the org work
      return json(data);
    }
    if (op === 'PullRequestSearch') {
      const data = await res.clone().json();
      const pr = { title: 'Org PR', url: 'p', state: 'MERGED', merged: true, createdAt: '2025-05-01T00:00:00Z', mergedAt: '2025-05-01T01:00:00Z',
        additions: 1, deletions: 1, changedFiles: 1, repository: { nameWithOwner: 'acme/secret-app', isPrivate: true, owner: { login: 'acme' } } };
      data.data.search.nodes.push(pr, { ...pr, url: 'p2' });
      return json(data);
    }
    return res;
  };
  const s = await startServer({ github });
  t.after(s.close);

  const me = await (await fetch(`${s.base}/api/v1/me/wrapped?year=2025`, { headers: { Authorization: 'Bearer user-token' } })).json();
  assert.ok(ops.includes('RepoHistory'), 'private repos from PRs are read directly');
  assert.equal(me.repositories.top[0].nameWithOwner, 'acme/secret-app');
  assert.equal(me.repositories.top[0].commits, 500);
  assert.equal(me.languages.favourite.name, 'C++');
  assert.equal(me.summary.commits, 540);
  assert.equal(me.privateWork.reason, 'reconstructed');
  assert.equal(me.privateWork.detailsHidden, false);
  assert.equal(ops.filter((o) => o === 'CommitSample').length, 2, 'commit clock re-sampled from the real top repos');

  // Public lookups never read private repos (the server token can't, and shouldn't).
  ops.length = 0;
  await fetch(`${s.base}/api/v1/wrapped/octocat?year=2025`);
  assert.ok(!ops.includes('RepoHistory'));
});

/** In-memory stand-in for Upstash's REST pipeline endpoint. */
function fakeRedis() {
  const strings = new Map();
  const sets = new Map();
  const hashes = new Map();
  const run = ([cmd, key, ...args]) => {
    switch (cmd) {
      case 'INCR': strings.set(key, (Number(strings.get(key)) || 0) + 1); return strings.get(key);
      case 'GET': return strings.has(key) ? String(strings.get(key)) : null;
      case 'SADD': { const s = sets.get(key) ?? new Set(); const had = s.has(args[0]); s.add(args[0]); sets.set(key, s); return had ? 0 : 1; }
      case 'SCARD': return sets.get(key)?.size ?? 0;
      case 'HINCRBY': { const h = hashes.get(key) ?? new Map(); h.set(args[0], (h.get(args[0]) ?? 0) + Number(args[1])); hashes.set(key, h); return h.get(args[0]); }
      case 'HGETALL': return [...(hashes.get(key) ?? new Map())].flatMap(([k, v]) => [k, String(v)]);
      default: throw new Error(`unsupported ${cmd}`);
    }
  };
  const fetchImpl = async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer redis-token');
    return json(JSON.parse(init.body).map((c) => ({ result: run(c) })));
  };
  return { fetchImpl, sets };
}

async function startWithAnalytics(t, { adminToken = 'stats-secret' } = {}) {
  const { createAnalytics } = require('../src/lib/analytics');
  const redis = fakeRedis();
  const config = loadConfig({ GITHUB_ACCESS_TOKEN: 'x', RATE_LIMIT_PER_MINUTE: '1000', STATS_ADMIN_TOKEN: adminToken ?? '' });
  const github = fakeGitHub();
  const service = createWrappedService({
    client: createGitHubClient({ fetchImpl: github.fetchImpl, logger: silent }), serverToken: 'x', cache: createCache(), logger: silent,
    pageFetch: async () => new Response('', { status: 503 }),
  });
  const analytics = createAnalytics({ url: 'https://redis.example', token: 'redis-token', salt: 's', fetchImpl: redis.fetchImpl, logger: silent });
  const app = createApp({ config, service, logger: silent, analytics });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) => fetch(`${base}/api/v1/events`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { base, post, redis };
}

test('analytics: views and shares are counted, unique people by hashed login only', async (t) => {
  const { base, post, redis } = await startWithAnalytics(t);
  assert.equal((await post({ type: 'wrapped', login: 'Octocat', year: 2025, mode: 'public' })).status, 204);
  await post({ type: 'wrapped', login: 'octocat', year: 2025, mode: 'authenticated' }); // same person, different case
  await post({ type: 'wrapped', login: 'torvalds', year: 2025, mode: 'public' });
  await post({ type: 'share', login: 'octocat', channel: 'system', theme: 'midnight', format: 'story' });
  await post({ type: 'share', login: 'octocat', channel: 'download', theme: 'receipt', format: 'post' });
  assert.equal((await post({ type: 'share', login: 'octocat', channel: 'x', theme: 'github-dark', format: 'story' })).status, 204);

  const pub = await (await fetch(`${base}/api/v1/stats`)).json();
  assert.deepEqual(pub, { available: true, wrapped: 3, developers: 2, shares: 3 });

  const stored = [...redis.sets.get('gw:profiles')];
  assert.equal(stored.length, 2);
  assert.ok(stored.every((v) => /^[0-9a-f]{32}$/.test(v)), 'only hashes are stored');
  assert.ok(!stored.some((v) => /octocat|torvalds/i.test(v)));

  const report = await (await fetch(`${base}/api/v1/admin/stats`, { headers: { Authorization: 'Bearer stats-secret' } })).json();
  assert.equal(report.wrapped.uniqueSignedInUsers, 1);
  assert.equal(report.shares.uniqueSharers, 1);
  assert.equal(report.shares.shareRate, 50);
  assert.equal(report.shares.byTheme['github-dark'], 1);
  assert.deepEqual(report.shares.byChannel, { system: 1, download: 1, x: 1 });
  assert.equal(report.wrapped.byYear[2025].developers, 2);
});

test('analytics: bad events are rejected and the admin report is protected', async (t) => {
  const { base, post } = await startWithAnalytics(t);
  assert.equal((await post({ type: 'wrapped', login: 'bad name!', year: 2025, mode: 'public' })).status, 400);
  assert.equal((await post({ type: 'share', login: 'octocat', channel: 'carrier-pigeon', theme: 'receipt', format: 'story' })).status, 400);
  assert.equal((await post({ type: 'wrapped', login: 'octocat', year: 1999, mode: 'public' })).status, 400);
  assert.equal((await fetch(`${base}/api/v1/admin/stats`)).status, 401);
  assert.equal((await fetch(`${base}/api/v1/admin/stats`, { headers: { Authorization: 'Bearer nope' } })).status, 401);
});

test('analytics: without a database everything still works and stats say unavailable', async (t) => {
  const s = await startServer(); // no Redis configured
  t.after(s.close);
  const res = await fetch(`${s.base}/api/v1/events`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'wrapped', login: 'octocat', year: 2025, mode: 'public' }) });
  assert.equal(res.status, 204);
  assert.deepEqual(await (await fetch(`${s.base}/api/v1/stats`)).json(), { available: false });
  assert.equal((await fetch(`${s.base}/api/v1/admin/stats`)).status, 404);
});
