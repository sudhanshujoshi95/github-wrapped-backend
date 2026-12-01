# GitHub Wrapped API

Spotify-Wrapped-style yearly stats for any GitHub account: streaks, busiest days, languages,
commit clock, pull requests, reviews, a developer archetype, badges, and ready-to-render story slides.

Express 5 on Node ≥ 20.12, deployed to Vercel. The only dependencies are `express` and `cors`.

## Quick start

```bash
cp .env.example .env        # add GITHUB_ACCESS_TOKEN
npm install
npm run dev                 # http://localhost:3000
npm test
```

```bash
curl "localhost:3000/api/v1/wrapped/octocat?year=2025"
```

## Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/wrapped/:username` | Full Wrapped for a public profile |
| GET | `/api/v1/wrapped/:username/:section` | A single section (see below) |
| GET | `/api/v1/me/wrapped` | Your own Wrapped, including private work. Header `Authorization: Bearer <GitHub token>` |
| GET | `/api/v1/me/wrapped/:section` | A single section of your own Wrapped |
| GET | `/auth/github` | Starts GitHub sign-in (only when OAuth is configured). `?private=1` also asks for private repo details; `?redirect=` picks an allowed return URL |
| GET | `/auth/github/callback` | OAuth callback. Redirects to `OAUTH_SUCCESS_REDIRECT_URL#access_token=…` |
| POST | `/auth/github/revoke` | Sign out: revokes the Bearer token with GitHub |
| GET | `/github-wrapped/:username` | **Legacy** response shape used by the Flutter app |
| GET | `/health` | Health check |

**Query parameters**

- `year`: 2008 up to the current year. The default is the current year in December and the previous year otherwise.
- `tz`: an IANA time zone (for example `Asia/Kolkata`) for the commit clock. By default each commit's own author time zone is used.

**Sections:** `meta`, `profile`, `summary`, `privateWork`, `calendar`, `languages`, `repositories`,
`pullRequests`, `issues`, `reviews`, `commitClock`, `stars`, `persona`, `slides`.

### What's in a Wrapped

| Section | Highlights |
|---|---|
| `summary` | Total contributions, commits, PRs, issues, reviews, new repos, private contributions, active days |
| `calendar` | Busiest day, week, month and weekday, longest streak, current streak, longest break, weekend share, a by-month and by-weekday breakdown, and a full `heatmap` |
| `languages` | Languages of the year, weighted by your commits and each repo's code share |
| `repositories` | Top repos by commits, own vs. other people's repos, repos created this year, most-starred repo |
| `pullRequests` | Opened and merged counts, merge rate, median time to merge, fastest merge, biggest PR, lines added and removed, PRs to open source |
| `issues` / `reviews` | Counts and top repositories |
| `commitClock` | Commits by hour, peak hour, persona (Night Owl, Early Bird…), favourite commit day, commit-message words, number of "fix" commits |
| `stars` | Repos you starred this year and the languages you starred |
| `persona` | An archetype (The Machine, The Collaborator, The Marathoner…) and badges |
| `slides` | An ordered list of story cards `{ id, title, value, unit, caption }`, ready to render one per screen |

`meta.notes` says when a section is based on a sample (for example, more than 200 PRs) or when it was unavailable.

### Errors

```json
{ "error": { "code": "user_not_found", "message": "No GitHub user with that username." } }
```

| Status | Codes |
|---|---|
| 400 | `invalid_username`, `invalid_year`, `invalid_tz` |
| 401 | `missing_token`, `invalid_token` |
| 404 | `user_not_found`, `unknown_section` |
| 429 | `rate_limited`, `github_rate_limited` |
| 502 / 504 | GitHub problems |

## Public vs. signed-in, and private work

| | Public lookup | Sign in (standard, `read:user`) | Sign in + private details (`read:user repo`) |
|---|---|---|---|
| Profile, public repos/PRs/issues | ✅ | ✅ | ✅ |
| Private contributions in totals, streaks, calendar | only if the user shares them on their profile, and often partial | ✅ | ✅ |
| Private repo details (top repos, languages, commit clock, private PRs) | ❌ | ❌ | ✅, except orgs that haven't approved the app |

- **Public** (`/api/v1/wrapped/:username`) uses the server's `GITHUB_ACCESS_TOKEN`. Responses can be cached by the CDN.
- **Signed in** (`/api/v1/me/wrapped`) uses the caller's own token. The backend never stores it, and responses are `private, no-store`.
- **Two sign-in levels.** `/auth/github` asks for `GITHUB_OAUTH_SCOPES`, which defaults to `read:user`. `/auth/github?private=1` asks for `GITHUB_OAUTH_PRIVATE_SCOPES`, which defaults to `read:user repo`. GitHub OAuth Apps have no read-only private-repo scope, so the second level is opt-in. Scopes are never taken from the request.
- **Organisations** that restrict OAuth Apps, or use SAML SSO, hide their repositories until an admin approves the app or the user authorizes it for SSO.
- **What responses report:** `meta.access` holds the token's granted scopes. `privateWork` (`contributions`, `share`, `reason`) says how much work was counted without details, and why. `reason` is one of `public_lookup`, `needs_private_access`, `organization_restricted` or `unknown`.

### Setting up sign-in

1. Create an OAuth App at <https://github.com/settings/developers>. Set its *Authorization callback URL* to
   `https://<your-api>/auth/github/callback`.
2. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `GITHUB_OAUTH_CALLBACK_URL` (the same callback URL).
3. Set `OAUTH_SUCCESS_REDIRECT_URL` to the frontend URL(s) allowed to receive the token, comma-separated, for example
   `https://wrapped.example/,http://localhost:5173/`. The frontend passes `?redirect=` to choose one.
4. Add the frontend's origin to `CORS_ORIGINS`, or leave it as `*`.

## How it works

```
server.js                 boots config, wires everything, exports the app for Vercel
src/app.js                Express app, rate limiting, error handling
src/routes/               wrapped (v1 + legacy) and auth routes
src/service.js            caching, public vs. signed-in mode
src/github/               GraphQL client, queries, parallel fetch
src/stats/                pure functions: calendar, languages, repositories, collaboration,
                          commitClock, persona, slides, plus the legacy response mapper
test/                     node:test, no network
```

Each Wrapped is built from 8–9 GitHub GraphQL requests that run in parallel, typically in 3–7 seconds. Results are cached
in memory for 15 minutes, and public responses also carry CDN cache headers.
Usernames and all other input are passed as GraphQL **variables**, never pasted into the query text.
