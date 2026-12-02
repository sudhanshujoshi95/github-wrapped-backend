'use strict';

const express = require('express');
const cors = require('cors');
const { rateLimit } = require('./lib/rateLimit');
const { HttpError } = require('./lib/errors');
const { wrappedRouter, legacyRouter } = require('./routes/wrapped');
const { authRouter } = require('./routes/auth');
const { statsRouter } = require('./routes/stats');
const { createAnalytics } = require('./lib/analytics');
const { SECTIONS } = require('./stats');

function createApp({ config, service, fetchImpl = globalThis.fetch, logger = console, analytics = createAnalytics({ ...config.analytics, fetchImpl, logger }) }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', true);

  app.use(cors({ origin: config.corsOrigin }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    // Never leak URLs (e.g. the OAuth callback's ?code=) to other sites via Referer.
    res.set('Referrer-Policy', 'no-referrer');
    // This is a JSON API: nothing should frame it.
    res.set('X-Frame-Options', 'DENY');
    res.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    if (config.secureCookies) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  app.get('/', (req, res) => {
    res.json({
      name: 'GitHub Wrapped API',
      features: {
        signIn: Boolean(config.oauth),
        signInType: config.oauth?.type ?? null,
        // GitHub App only: where users add the app to their account/organisation so their
        // private repositories can be read (read-only).
        installUrl: config.oauth?.installUrl ?? null,
      },
      endpoints: {
        'GET /api/v1/wrapped/:username': 'Full Wrapped for a public profile. Query: year, tz',
        'GET /api/v1/wrapped/:username/:section': `One section: ${SECTIONS.join(', ')}`,
        'GET /api/v1/me/wrapped': 'Your own Wrapped (incl. private) — header Authorization: Bearer <GitHub token>',
        'GET /api/v1/me/wrapped/:section': 'One section of your own Wrapped',
        'GET /auth/github': config.oauth ? 'Start GitHub sign-in' : 'GitHub sign-in (not configured)',
        'POST /auth/github/revoke': 'Sign out (revoke token)',
        'GET /github-wrapped/:username': 'Legacy response shape (Flutter app)',
        'POST /api/v1/events': 'Report a view or a share (used by the frontend)',
        'GET /api/v1/stats': 'Public usage numbers',
        'GET /health': 'Health check',
      },
    });
  });
  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  const limiter = rateLimit(config.rateLimit);
  app.use('/api', limiter);
  app.use('/github-wrapped', limiter);
  app.use('/auth', limiter);

  app.use('/api/v1', wrappedRouter(service));
  app.use('/api/v1', statsRouter({ analytics, adminToken: config.analytics?.adminToken }));
  app.use('/auth', authRouter(config, { fetchImpl, logger }));
  app.use(legacyRouter(service));

  app.use((req, res, next) => next(new HttpError(404, 'not_found', 'No such endpoint. See GET / for the list.')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) logger.error(`[${req.method} ${req.path}]`, err.code || err.name, err.message);
    if (err.details?.resetAt) {
      const seconds = Math.ceil((Date.parse(err.details.resetAt) - Date.now()) / 1000);
      if (seconds > 0) res.set('Retry-After', String(seconds));
    }
    res.set('Cache-Control', 'no-store');
    res.status(status).json({
      error: {
        code: err instanceof HttpError ? err.code : 'internal_error',
        message: err instanceof HttpError ? err.message : 'Something went wrong.',
        ...(err.details ? { details: err.details } : {}),
      },
    });
  });

  return app;
}

module.exports = { createApp };
