'use strict';

const toInt = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/**
 * Reads configuration from the environment. Throws at boot when something required is
 * missing, so a misconfigured deploy fails loudly instead of serving broken responses.
 */
function loadConfig(env = process.env) {
  const githubToken = (env.GITHUB_ACCESS_TOKEN || '').trim();
  if (!githubToken) {
    throw new Error(
      'GITHUB_ACCESS_TOKEN is not set. Create a GitHub token (no scopes needed for public data) ' +
        'and set it in .env locally or in the Vercel project settings.',
    );
  }

  const oauth = loadSignIn(env);

  const corsOrigins = (env.CORS_ORIGINS || '*').trim();

  return {
    port: toInt(env.PORT, 3000),
    githubToken,
    oauth,
    corsOrigin: corsOrigins === '*' ? '*' : corsOrigins.split(',').map((s) => s.trim()).filter(Boolean),
    cache: {
      ttlMs: toInt(env.CACHE_TTL_SECONDS, 900) * 1000,
      maxEntries: toInt(env.CACHE_MAX_ENTRIES, 200),
    },
    rateLimit: {
      windowMs: 60_000,
      max: toInt(env.RATE_LIMIT_PER_MINUTE, 30),
    },
    // Usage stats (optional). Upstash Redis via the Vercel Marketplace sets KV_REST_API_*;
    // a direct Upstash database uses UPSTASH_REDIS_REST_*.
    analytics: {
      url: env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || null,
      token: env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || null,
      salt: env.ANALYTICS_SALT || '',
      adminToken: env.STATS_ADMIN_TOKEN || null,
    },
    trustProxy: Boolean(env.VERCEL) || env.TRUST_PROXY === 'true',
    secureCookies: env.NODE_ENV === 'production' || Boolean(env.VERCEL),
  };
}

/**
 * "Sign in with GitHub" settings. Two kinds of GitHub app are supported; when both are
 * configured the GitHub App wins unless GITHUB_SIGN_IN=oauth-app.
 *
 *  - GitHub App (recommended): read-only permissions chosen in the app's settings, user tokens
 *    that expire after 8 hours, and private repos only where the user/org installed the app.
 *    GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET, GITHUB_APP_SLUG
 *  - OAuth App (legacy): scopes per sign-in; private repo details need `repo` (read & write).
 *    GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET
 *
 * Both need GITHUB_OAUTH_CALLBACK_URL and OAUTH_SUCCESS_REDIRECT_URL.
 */
function loadSignIn(env) {
  const appVars = ['GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_SLUG'];
  const oauthVars = ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'];
  const shared = ['GITHUB_OAUTH_CALLBACK_URL', 'OAUTH_SUCCESS_REDIRECT_URL'];
  const anySet = (names) => names.some((n) => env[n]);
  const requireAll = (names, label) => {
    const missing = names.filter((n) => !env[n]);
    if (missing.length) throw new Error(`${label} is partially configured. Missing: ${missing.join(', ')}`);
  };

  const forced = env.GITHUB_SIGN_IN;
  if (forced && !['github-app', 'oauth-app'].includes(forced)) {
    throw new Error('GITHUB_SIGN_IN must be "github-app" or "oauth-app".');
  }
  if (anySet(appVars)) requireAll([...appVars, ...shared], 'GitHub App sign-in');
  if (anySet(oauthVars)) requireAll([...oauthVars, ...shared], 'GitHub OAuth');

  let type = null;
  if (forced === 'oauth-app' || (!forced && !anySet(appVars))) type = anySet(oauthVars) ? 'oauth-app' : null;
  else if (anySet(appVars)) type = 'github-app';
  if (forced && !type) throw new Error(`GITHUB_SIGN_IN=${forced} but that app's credentials are not set.`);
  if (!type) return null;

  let redirectUrls;
  try {
    redirectUrls = env.OAUTH_SUCCESS_REDIRECT_URL.split(',').map((u) => u.trim()).filter(Boolean)
      .map((u) => new URL(u).href);
  } catch {
    throw new Error('OAUTH_SUCCESS_REDIRECT_URL must be one or more absolute URLs, comma-separated.');
  }

  const common = {
    type,
    callbackUrl: env.GITHUB_OAUTH_CALLBACK_URL,
    // Where the browser may be sent back to after sign-in. The first one is the default;
    // the frontend can pick another from this list (e.g. localhost while developing).
    redirectUrls,
  };
  if (type === 'github-app') {
    return {
      ...common,
      clientId: env.GITHUB_APP_CLIENT_ID,
      clientSecret: env.GITHUB_APP_CLIENT_SECRET,
      appSlug: env.GITHUB_APP_SLUG,
      installUrl: `https://github.com/apps/${encodeURIComponent(env.GITHUB_APP_SLUG)}/installations/new`,
    };
  }
  return {
    ...common,
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: env.GITHUB_CLIENT_SECRET,
    // Standard sign-in: profile + contribution counts (private work shows up as totals).
    scopes: env.GITHUB_OAUTH_SCOPES || 'read:user',
    // Opt-in sign-in that also reads private repository details. GitHub OAuth Apps have no
    // read-only private-repo scope, so this asks for `repo` (read & write).
    privateScopes: env.GITHUB_OAUTH_PRIVATE_SCOPES || 'read:user repo',
  };
}

module.exports = { loadConfig };
