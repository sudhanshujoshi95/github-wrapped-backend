'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { HttpError } = require('../lib/errors');

const STATE_COOKIE = 'gw_oauth_state';

function readCookie(req, name) {
  for (const part of (req.get('cookie') || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

const safeEqual = (a, b) => {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
};

/**
 * GitHub sign-in (web flow), for either a GitHub App or an OAuth App (see loadSignIn in config).
 * GitHub OAuth web flow. The access token is handed to the frontend in the URL fragment of an
 * allowed OAUTH_SUCCESS_REDIRECT_URL (fragments are never sent to servers); the backend stores nothing.
 * The frontend then calls /api/v1/me/wrapped with "Authorization: Bearer <token>".
 */
function authRouter({ oauth, secureCookies }, { fetchImpl = globalThis.fetch, logger = console } = {}) {
  const router = express.Router();

  router.use((req, res, next) => {
    if (!oauth) return next(new HttpError(404, 'oauth_disabled', 'GitHub sign-in is not configured on this server.'));
    res.set('Cache-Control', 'no-store');
    return next();
  });

  const cookie = (value, maxAge) => [
    `${STATE_COOKIE}=${value}`, 'Path=/auth', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`,
    ...(secureCookies ? ['Secure'] : []),
  ].join('; ');

  const redirectFor = (index) => oauth.redirectUrls[index] ?? oauth.redirectUrls[0];
  const finish = (res, redirectIndex, params) => {
    res.set('Set-Cookie', cookie('', 0));
    res.redirect(302, `${redirectFor(redirectIndex)}#${new URLSearchParams(params)}`);
  };

  /**
   * Starts sign-in.
   *   ?private=1      OAuth App only: also ask for private repository details (GITHUB_OAUTH_PRIVATE_SCOPES).
   *                   A GitHub App's permissions are fixed in its settings, so this is ignored.
   *   ?redirect=URL   where to return afterwards; must be one of OAUTH_SUCCESS_REDIRECT_URL
   * The scopes themselves are never taken from the request.
   */
  router.get('/github', (req, res) => {
    let redirectIndex = 0;
    if (req.query.redirect !== undefined) {
      let wanted;
      try {
        wanted = new URL(String(req.query.redirect)).href;
      } catch {
        wanted = null;
      }
      redirectIndex = wanted ? oauth.redirectUrls.indexOf(wanted) : -1;
      if (redirectIndex < 0) {
        throw new HttpError(400, 'invalid_redirect', 'That redirect URL is not allowed. Add it to OAUTH_SUCCESS_REDIRECT_URL.');
      }
    }
    const wantsPrivate = req.query.private === '1';

    const state = crypto.randomBytes(16).toString('hex');
    res.set('Set-Cookie', cookie(`${state}.${redirectIndex}`, 600));
    const url = new URL('https://github.com/login/oauth/authorize');
    const params = {
      client_id: oauth.clientId,
      redirect_uri: oauth.callbackUrl,
      state,
      // Always show GitHub's account picker. Without it, GitHub silently reuses whoever is
      // logged in to github.com in this browser, so there's no way to pick another account.
      prompt: 'select_account',
    };
    if (oauth.type === 'oauth-app') params.scope = wantsPrivate ? oauth.privateScopes : oauth.scopes;
    url.search = new URLSearchParams(params).toString();
    res.redirect(302, url.toString());
  });

  /**
   * GitHub App "Setup URL": GitHub sends people here after they install (or change) the app on
   * their account or organisation. Their old token predates the installation, so start a fresh
   * sign-in; the new token can see the newly granted repositories.
   */
  router.get('/github/installed', (req, res) => {
    res.redirect(302, `${req.baseUrl}/github`);
  });

  router.get('/github/callback', async (req, res) => {
    const { code, state, error } = req.query;
    const [expected, indexPart] = (readCookie(req, STATE_COOKIE) || '').split('.');
    const redirectIndex = Number.parseInt(indexPart, 10) || 0;
    if (error) return finish(res, redirectIndex, { error: String(error) });
    // A GitHub App set to "request user authorization during installation" lands here straight
    // from the install screen, without a sign-in we started. Start a proper one instead.
    if (req.query.setup_action && !expected) return res.redirect(302, `${req.baseUrl}/github`);
    if (!code || !state || !expected || !safeEqual(state, expected)) {
      return finish(res, redirectIndex, { error: 'invalid_state' });
    }

    let body;
    try {
      const resp = await fetchImpl('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: oauth.clientId,
          client_secret: oauth.clientSecret,
          code: String(code),
          redirect_uri: oauth.callbackUrl,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      body = await resp.json();
    } catch {
      logger.error('GitHub OAuth token exchange failed (network).');
      return finish(res, redirectIndex, { error: 'exchange_failed' });
    }
    if (!body.access_token) {
      logger.warn('GitHub OAuth token exchange rejected:', body.error || 'unknown');
      return finish(res, redirectIndex, { error: body.error || 'exchange_failed' });
    }
    // GitHub App tokens expire (expires_in, usually 8h). The refresh_token it also returns is
    // deliberately dropped: it lives 6 months and would turn a leaked browser token into a
    // long-lived one. When the access token expires, the user simply signs in again.
    const params = { access_token: body.access_token, token_type: 'bearer', scope: body.scope || '' };
    if (body.expires_in) params.expires_in = String(body.expires_in);
    return finish(res, redirectIndex, params);
  });

  /** Sign out: revokes the token with GitHub so it cannot be reused. */
  router.post('/github/revoke', async (req, res) => {
    const match = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
    if (!match) throw new HttpError(401, 'missing_token', 'Send the token to revoke as a Bearer token.');
    const basic = Buffer.from(`${oauth.clientId}:${oauth.clientSecret}`).toString('base64');
    const resp = await fetchImpl(`https://api.github.com/applications/${oauth.clientId}/token`, {
      method: 'DELETE',
      headers: {
        Authorization: `Basic ${basic}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'github-wrapped-backend',
      },
      body: JSON.stringify({ access_token: match[1] }),
      signal: AbortSignal.timeout(10_000),
    });
    if (resp.status !== 204 && resp.status !== 404) {
      throw new HttpError(502, 'revoke_failed', 'GitHub did not revoke the token.');
    }
    res.status(204).end();
  });

  return router;
}

module.exports = { authRouter };
