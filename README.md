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
| GET | `/auth/github` | Starts GitHub sign-in (only when OAuth is configured) |
| GET | `/auth/github/callback` | OAuth callback. Redirects to `OAUTH_SUCCESS_REDIRECT_URL#access_token=…` |
| POST | `/auth/github/revoke` | Sign out: revokes the Bearer token with GitHub |
| GET | `/github-wrapped/:username` | **Legacy** response shape used by the Flutter app |
| GET | `/health` | Health check |

**Query parameters**

- `year`: 2008 up to the current year. The default is the current year in December and the previous year otherwise.
- `tz`: an IANA time zone (for example `Asia/Kolkata`) for the commit clock. By default each commit's own author time zone is used.

**Sections:** `meta`, `profile`, `summary`, `calendar`, `languages`, `repositories`,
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

## Public vs. signed-in

- **Public** (`/api/v1/wrapped/:username`) uses the server's `GITHUB_ACCESS_TOKEN`, so only public activity is visible. Private work shows up only as an anonymous count, and only if the user has enabled that on their profile. Responses are CDN-cacheable.
- **Signed in** (`/api/v1/me/wrapped`) uses the caller's own token. The backend never stores it. Responses are sent with `Cache-Control: private, no-store`.

To enable sign-in, create a GitHub OAuth App and set the `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
`GITHUB_OAUTH_CALLBACK_URL` and `OAUTH_SUCCESS_REDIRECT_URL` variables. The frontend sends users to `/auth/github`,
reads `access_token` from the URL fragment it is redirected back to, and calls `/api/v1/me/wrapped`.
The default scope is `read:user`. Add `repo` to `GITHUB_OAUTH_SCOPES` to see details of private repositories. GitHub
has no read-only version of that scope, so this is a trade-off.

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
