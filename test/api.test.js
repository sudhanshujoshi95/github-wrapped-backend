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

test('OAuth: disabled without config; with config, state cookie is enforced', async (t) => {
  const off = await startServer();
  t.after(off.close);
  assert.equal((await fetch(`${off.base}/auth/github`, { redirect: 'manual' })).status, 404);

  const github = fakeGitHub();
  const inner = github.fetchImpl;
  github.fetchImpl = async (url, init) => (String(url).includes('login/oauth/access_token')
    ? json({ access_token: 'gho_new', scope: 'read:user' })
    : inner(url, init));
  const s = await startServer({
    github,
    env: {
      GITHUB_CLIENT_ID: 'cid',
      GITHUB_CLIENT_SECRET: 'secret',
      GITHUB_OAUTH_CALLBACK_URL: 'https://api.example/auth/github/callback',
      OAUTH_SUCCESS_REDIRECT_URL: 'https://app.example/signed-in',
    },
  });
  t.after(s.close);

  const start = await fetch(`${s.base}/auth/github`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const cookie = start.headers.get('set-cookie').split(';')[0];
  assert.ok(cookie.endsWith(state));

  const forged = await fetch(`${s.base}/auth/github/callback?code=c&state=${state}`, { redirect: 'manual' });
  assert.match(forged.headers.get('location'), /#error=invalid_state$/);

  const ok = await fetch(`${s.base}/auth/github/callback?code=c&state=${state}`, { redirect: 'manual', headers: { cookie } });
  assert.equal(ok.headers.get('location'), 'https://app.example/signed-in#access_token=gho_new&token_type=bearer&scope=read%3Auser');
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
