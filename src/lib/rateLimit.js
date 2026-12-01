'use strict';

const { HttpError } = require('./errors');

/**
 * Fixed-window per-IP limiter. Best effort on serverless (each instance counts separately),
 * but it stops a single client from draining the server's GitHub quota through one instance.
 */
function rateLimit({ windowMs = 60_000, max = 30, now = Date.now } = {}) {
  const hits = new Map();

  return function rateLimitMiddleware(req, res, next) {
    const t = now();
    const key = req.ip || 'unknown';
    let entry = hits.get(key);
    if (!entry || entry.reset <= t) {
      entry = { count: 0, reset: t + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;

    if (hits.size > 10_000) {
      for (const [k, v] of hits) if (v.reset <= t) hits.delete(k);
    }

    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.reset - t) / 1000)));
      return next(new HttpError(429, 'rate_limited', 'Too many requests. Please slow down.'));
    }
    return next();
  };
}

module.exports = { rateLimit };
