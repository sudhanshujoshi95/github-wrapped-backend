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
    oauth = {
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
      callbackUrl: env.GITHUB_OAUTH_CALLBACK_URL,
      successRedirectUrl: env.OAUTH_SUCCESS_REDIRECT_URL,
      scopes: env.GITHUB_OAUTH_SCOPES || 'read:user',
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
