'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { HttpError } = require('../lib/errors');
const { parseUsername, FIRST_YEAR } = require('../lib/validate');
const { SHARE_CHANNELS, SHARE_THEMES, SHARE_FORMATS } = require('../lib/analytics');

const oneOf = (value, allowed, name) => {
  if (!allowed.includes(value)) throw new HttpError(400, 'invalid_event', `${name} must be one of: ${allowed.join(', ')}.`);
  return value;
};

/**
 * Usage stats.
 *   POST /api/v1/events        the frontend reports "a Wrapped was viewed" and "a card was shared"
 *   GET  /api/v1/stats         public headline numbers (for a "N developers unwrapped" counter)
 *   GET  /api/v1/admin/stats   full report; needs "Authorization: Bearer <STATS_ADMIN_TOKEN>"
 *
 * Views are counted from the frontend rather than when the API builds a Wrapped, because CDN
 * caching means many views never reach the API at all.
 */
function statsRouter({ analytics, adminToken, now = () => new Date() }) {
  const router = express.Router();
  const json = express.json({ limit: '2kb' });

  router.post('/events', json, async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const login = parseUsername(body.login);
    const type = oneOf(body.type, ['wrapped', 'share'], 'type');
    if (type === 'wrapped') {
      const year = Number(body.year);
      if (!Number.isInteger(year) || year < FIRST_YEAR || year > now().getUTCFullYear()) {
        throw new HttpError(400, 'invalid_event', 'year is out of range.');
      }
      const mode = oneOf(body.mode, ['public', 'authenticated'], 'mode');
      await analytics.recordWrapped({ login, year, mode });
    } else {
      await analytics.recordShare({
        login,
        channel: oneOf(body.channel, SHARE_CHANNELS, 'channel'),
        theme: oneOf(body.theme, SHARE_THEMES, 'theme'),
        format: oneOf(body.format, SHARE_FORMATS, 'format'),
      });
    }
    res.set('Cache-Control', 'no-store');
    res.status(204).end();
  });

  router.get('/stats', async (req, res) => {
    const summary = await analytics.publicSummary();
    res.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=3600');
    res.json(summary ? { available: true, ...summary } : { available: false });
  });

  router.get('/admin/stats', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!adminToken) throw new HttpError(404, 'not_found', 'Stats are not enabled on this server.');
    const given = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '')?.[1] ?? '';
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(adminToken).digest();
    if (!given || !crypto.timingSafeEqual(a, b)) throw new HttpError(401, 'unauthorized', 'Wrong or missing stats token.');
    const year = now().getUTCFullYear();
    const report = await analytics.fullReport({ years: [year - 1, year] });
    if (!report) throw new HttpError(503, 'analytics_unavailable', 'The stats database is not configured or not reachable.');
    res.json({ generatedAt: now().toISOString(), ...report });
  });

  return router;
}

module.exports = { statsRouter };
