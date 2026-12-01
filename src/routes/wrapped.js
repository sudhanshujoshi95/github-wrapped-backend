'use strict';

const express = require('express');
const { parseUsername, parseYear, parseTimeZone } = require('../lib/validate');
const { HttpError } = require('../lib/errors');
const { SECTIONS } = require('../stats');
const { toLegacyResponse } = require('../stats/legacy');

const publicCacheHeader = (year, now = new Date()) => (year < now.getUTCFullYear()
  ? 'public, max-age=300, s-maxage=86400, stale-while-revalidate=604800'
  : 'public, max-age=60, s-maxage=3600, stale-while-revalidate=86400');

function bearerToken(req) {
  const match = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
  if (!match) {
    throw new HttpError(401, 'missing_token',
      'Send your GitHub token as "Authorization: Bearer <token>", or sign in via /auth/github.');
  }
  return match[1];
}

function pickSection(wrapped, section) {
  if (section === undefined) return wrapped;
  if (!SECTIONS.includes(section)) {
    throw new HttpError(404, 'unknown_section', `Unknown section. Use one of: ${SECTIONS.join(', ')}.`);
  }
  return { meta: wrapped.meta, [section]: wrapped[section] };
}

function wrappedRouter(service) {
  const router = express.Router();

  const publicHandler = async (req, res) => {
    const username = parseUsername(req.params.username);
    const year = parseYear(req.query.year);
    const timeZone = parseTimeZone(req.query.tz);
    const body = pickSection((await service.getPublic(username, { year, timeZone })).wrapped, req.params.section);
    res.set('Cache-Control', publicCacheHeader(year));
    res.json(body);
  };

  const viewerHandler = async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('Vary', 'Authorization');
    const token = bearerToken(req);
    const year = parseYear(req.query.year);
    const timeZone = parseTimeZone(req.query.tz);
    const { wrapped } = await service.getForViewer(token, { year, timeZone });
    res.json(pickSection(wrapped, req.params.section));
  };

  router.get('/wrapped/:username', publicHandler);
  router.get('/wrapped/:username/:section', publicHandler);
  router.get('/me/wrapped', viewerHandler);
  router.get('/me/wrapped/:section', viewerHandler);
  return router;
}

/** Original endpoint used by the Flutter app. */
function legacyRouter(service) {
  const router = express.Router();
  router.get('/github-wrapped/:username', async (req, res) => {
    const username = parseUsername(req.params.username);
    const year = parseYear(req.query.year);
    const { wrapped, raw } = await service.getPublic(username, { year });
    res.set('Cache-Control', publicCacheHeader(year));
    res.json(toLegacyResponse(wrapped, raw));
  });
  return router;
}

module.exports = { wrappedRouter, legacyRouter };
