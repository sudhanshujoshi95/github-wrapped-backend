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

  let oauth = null;
  if (env.GITHUB_CLIENT_ID || env.GITHUB_CLIENT_SECRET) {
    const missing = ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'GITHUB_OAUTH_CALLBACK_URL', 'OAUTH_SUCCESS_REDIRECT_URL']
      .filter((name) => !env[name]);
    if (missing.length) {
      throw new Error(`GitHub OAuth is partially configured. Missing: ${missing.join(', ')}`);
    }
    let redirectUrls;
    try {
      redirectUrls = env.OAUTH_SUCCESS_REDIRECT_URL.split(',').map((u) => u.trim()).filter(Boolean)
        .map((u) => new URL(u).href);
    } catch {
      throw new Error('OAUTH_SUCCESS_REDIRECT_URL must be one or more absolute URLs, comma-separated.');
    }
    oauth = {
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
      callbackUrl: env.GITHUB_OAUTH_CALLBACK_URL,
      // Where the browser may be sent back to after sign-in. The first one is the default;
      // the frontend can pick another from this list (e.g. localhost while developing).
      redirectUrls,
      // Standard sign-in: profile + contribution counts (private work shows up as totals).
      scopes: env.GITHUB_OAUTH_SCOPES || 'read:user',
      // Opt-in sign-in that also reads private repository details. GitHub OAuth Apps have no
      // read-only private-repo scope, so this asks for `repo` (read & write).
      privateScopes: env.GITHUB_OAUTH_PRIVATE_SCOPES || 'read:user repo',
    };
  }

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
    trustProxy: Boolean(env.VERCEL) || env.TRUST_PROXY === 'true',
    secureCookies: env.NODE_ENV === 'production' || Boolean(env.VERCEL),
  };
}

module.exports = { loadConfig };
