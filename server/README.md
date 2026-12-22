# Hydro-Electric server

A small Express backend that

- serves the built site (`dist/`) with sensible cache and security headers,
- lets players sign in with Google (ID-token flow), and
- stores each player's progress (`hydro.*` keys, last-write-wins) in a database, and
- hosts community levels: signed-in players publish levels made in the editor (re-verified on the server), others play, rate, review and report them; signed-in play activity is logged.

Production uses MySQL / MariaDB; SQLite (Node's built-in `node:sqlite`, no native modules) is the default for development and tests. Node 24+ is required (developed on Node 26).

## Run it

```sh
npm run build                 # builds the static site into dist/
GOOGLE_CLIENT_ID=... npm run server    # development: SQLite at ./data/hydro.sqlite, http://127.0.0.1:3000
npm start                     # NODE_ENV=production (cookies are Secure by default)
```

Without `GOOGLE_CLIENT_ID` the site and API still run, sign-in is simply off (`GET /api/config` returns `{"auth":false}`).
Tables are created/updated automatically on start (`schema_version` table, idempotent migrations in `schema.ts`).

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Listen port (`0` = random). |
| `HOST` | `127.0.0.1` | Listen address. Use `0.0.0.0` only if nothing else fronts it. |
| `DATABASE_URL` | - | `mysql://user:pass@host:3306/dbname`. When set, MySQL is used. URL-encode special characters in the password. |
| `SQLITE_PATH` | `./data/hydro.sqlite` | SQLite file when `DATABASE_URL` is unset (directory is created). `data/` is in `.gitignore`. |
| `GOOGLE_CLIENT_ID` | - | OAuth Web client id. Unset = sign-in disabled (503 from `/api/auth/google`). |
| `ALLOWED_EMAIL_DOMAINS` | - | Comma list, e.g. `myschool.org,staff.myschool.org`. If set, only these exact domains may sign in (others get 403). Subdomains must be listed separately. |
| `SESSION_DAYS` | `30` | Session lifetime and cookie `Max-Age`. Fixed expiry (not sliding): after N days the player signs in again; their saves are untouched. |
| `COOKIE_SECURE` | `true` in production, else `false` | `Secure` attribute of the session cookie. Browsers treat `http://localhost` as secure context, so `false` in dev is fine; never serve production over plain HTTP. |
| `TRUST_PROXY` | `false` | Express `trust proxy`: `true`, a hop count (`1`), or a subnet list (`loopback, 10.0.0.0/8`). Needed behind a reverse proxy so client IPs (rate limits) and the public scheme/host (origin check, Secure cookies) are right. Do not set it when the server is directly exposed: clients could spoof `X-Forwarded-For`. |
| `ALLOWED_ORIGINS` | - | Extra origins (comma list, `https://example.com`) allowed to send mutating requests besides the server's own origin. Only `http(s)` origins are accepted (not `null`, `data:` or `file:`). |
| `ADMIN_EMAILS` | - | Administrators: comma and/or whitespace separated Google account addresses, case-insensitive; empty and syntactically invalid entries are ignored. Unset = nobody is an admin (the admin API answers `403`). See [Admin API](#admin-api) for the security notes. |
| `STATIC_DIR` | `dist` | Built site. If the directory does not exist only the API is served. |
| `NODE_ENV` | - | `production` flips the cookie default to Secure. |

## Google sign-in setup

1. Open Google Cloud Console, **APIs & Services > Credentials** (create a project and configure the OAuth consent screen first if asked; "External" is fine, or "Internal" for a Google Workspace school).
2. **Create credentials > OAuth client ID > Application type: Web application**.
3. **Authorised JavaScript origins**: add every origin the site is served from, e.g. `https://hydro.example.com` and, for development, `http://localhost:3000` (and `http://localhost:5173` if you use `vite dev` against a proxied API). Scheme, host and port must match exactly.
4. **Authorised redirect URIs**: leave empty. The Google Identity Services ID-token flow runs in the page and posts the credential to `/api/auth/google`; no redirect is used.
5. Copy the client id (`xxxx.apps.googleusercontent.com`) into `GOOGLE_CLIENT_ID`. There is no client secret in this flow; the server verifies the token's signature, expiry and audience (`aud` = your client id) with `google-auth-library`.

Sign-in is refused (401) when Google reports the email as unverified.

## MySQL setup

MySQL 8+ or MariaDB 10.6+, InnoDB, utf8mb4.

```sql
CREATE DATABASE hydro CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'hydro'@'%' IDENTIFIED BY 'a-long-random-password';   -- or 'localhost' / the app host's address
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON hydro.* TO 'hydro'@'%';
```

(`CREATE`/`ALTER`/`INDEX` are only needed so the server can run its migrations at start; after the first start you may reduce the grant to `SELECT, INSERT, UPDATE, DELETE` if you apply future migrations with a different account.)

```sh
DATABASE_URL='mysql://hydro:a-long-random-password@127.0.0.1:3306/hydro'
```

Notes:

- With the default `caching_sha2_password` plugin, a connection **without TLS** can fail with "needs the server's RSA public key". Connect over TLS by appending `?ssl={"rejectUnauthorized":true}` (URL-encoded: `?ssl=%7B%22rejectUnauthorized%22%3Atrue%7D`, plus a CA if yours is private) or, for a throwaway local server, `rejectUnauthorized:false`.
- Tables: `users`, `sessions`, `saves`, `levels`, `ratings`, `level_reports`, `activity`, `admin_log`, `schema_version`; all `utf8mb4`, keys are `utf8mb4_bin` (case-sensitive), values `MEDIUMTEXT`, timestamps `BIGINT` milliseconds. Key columns are at most `VARCHAR(255)`/`VARCHAR(80)` so primary keys stay far below InnoDB's index limit.
- The pool opens connections lazily (max 10).

## Deployment notes

- Put a TLS-terminating reverse proxy (nginx, Caddy, Traefik) in front, forward `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`, and set `TRUST_PROXY=1` (hop count of your proxies). Example nginx: `proxy_set_header Host $host; proxy_set_header X-Forwarded-For $remote_addr; proxy_set_header X-Forwarded-Proto $scheme;`.
- Bind to loopback (`HOST=127.0.0.1`) and let only the proxy reach the port.
- Keep `COOKIE_SECURE` on (default in production). The cookie is `hydro_session`, `HttpOnly; SameSite=Lax; Path=/`.
- Do not add a `Cross-Origin-Opener-Policy: same-origin` header at the proxy: Google's sign-in popup needs `same-origin-allow-popups` (or none). Add `Strict-Transport-Security` at the proxy once HTTPS works.
- Run under a process manager (systemd, pm2, Docker). SIGINT/SIGTERM close the HTTP server and the database cleanly.
- The server is a single process: rate limits are in memory per process. For several instances put limits at the proxy too.
- Back up the database. Sessions can be discarded (`TRUNCATE sessions`) at any time; everyone just signs in again.

## Security model

- **Session cookie** `hydro_session`: 32 random bytes (base64url). Only its SHA-256 is stored, so a database leak does not yield usable sessions. `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` per config, `Max-Age` = `SESSION_DAYS`. Expired sessions are rejected (and deleted) on use and purged at each sign-in.
- **CSRF**: every `POST/PUT/DELETE` must carry `X-Requested-With: hydro` (a custom header that cross-site pages cannot send without a CORS preflight, which this server never approves), JSON bodies must be `Content-Type: application/json`, and if an `Origin` header is present it must equal the request's own origin or appear in `ALLOWED_ORIGINS`. The client's `fetch` calls must send the header.
- **Rate limits** (in-memory, fixed one-minute windows): `/api/auth/*` 20 requests/min per client IP; `/api/saves` 120 requests/min per user; community levels: `POST`/`PUT /api/levels` **10 per hour per user** (they run the circuit simulator), every other `/api/levels...` route 120/min per user; `POST /api/activity` 300/min per user. Over the limit: `429` with `Retry-After`.
- **Headers on every response**: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and this Content-Security-Policy; `X-Powered-By` is removed; API responses are `Cache-Control: no-store`.

  ```
  default-src 'self'; script-src 'self' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com/gsi/;
  connect-src 'self' https://accounts.google.com/gsi/; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style;
  img-src 'self' data: https://*.googleusercontent.com; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'
  ```

  Reasoning: everything is same-origin except the Google Identity Services script (`/gsi/client`), its iframe/button and fetches (`/gsi/`), its stylesheet (`/gsi/style`; `'unsafe-inline'` styles are required by GIS and by the game's inline styles) and Google profile pictures (`*.googleusercontent.com`). Plugins are off, `<base>` is pinned, and only this site may frame itself. `strict-origin-when-cross-origin` still sends the origin (never the path) to Google over HTTPS, which is what GIS's origin check needs; `no-referrer` would break sign-in. If you embed the game in another site, widen `frame-ancestors` in `app.ts`.
- **Errors** never contain stack traces or SQL; unexpected errors return `500 {"error":"Internal server error"}` and log only the error class and driver code. Tokens, cookies and emails are never logged.
- Static files: dotfiles are never served; path traversal is handled by Express's `send`.

## API

All JSON under `/api`; mutating requests need `X-Requested-With: hydro`.

| Request | Result |
| --- | --- |
| `GET /api/config` | `{auth, googleClientId?}` |
| `GET /api/me` | `200 {user:{id,name,email,picture,isAdmin}}` / `401` (`isAdmin` is true when the stored email is in `ADMIN_EMAILS`; the sign-in response has no such field) |
| `POST /api/auth/google` `{credential}` | `200 {user}` + cookie; `400` bad credential field, `401` token invalid or email unverified, `403` domain not allowed, `503` not configured |
| `POST /api/auth/logout` | `204`, always |
| `DELETE /api/me` | `204` (deletes user, saves, sessions, own levels with their ratings and the reports about them, the reports you made, own ratings, activity); `401` |
| `GET /api/saves` | `200 {saves:{key:{value,updatedAt}}}` (`value:null` = deleted tombstone) |
| `PUT /api/saves` `{saves:{...}}` | `200` with the complete current `{saves}` |

`PUT /api/saves` rules:

- A key is written only if its `updatedAt` is **strictly greater** than the stored one (or the key is new). Otherwise the stored entry is kept; compare the response with what you sent to reconcile. Done atomically in the database, so parallel requests converge on the newest write.
- Keys match `^hydro\.[A-Za-z0-9._-]{1,64}$`; `value` is a string of at most 200 000 characters (well-formed Unicode) or `null`; `updatedAt` is an integer number of milliseconds, `0 <= updatedAt <= now + 1 day`.
- **Future-dated writes are rejected** (400), not clamped: clamping would silently change the timestamp the client reconciles against. A device with a clock more than a day ahead gets a clear error message.
- At most 100 keys per request, at most 300 keys per user (tombstones count; updating an existing key at the cap is fine). `400` with a message otherwise.
- The whole request is validated first and applied in one transaction, so a bad key never half-applies. Body limit 2 MB (`413`); sign-in body limit 32 KB.
- `401` when signed out, `415` when not `application/json`, `429` when rate limited.

### Community levels

All routes need a session (`401`) and, when mutating, the CSRF header/Origin rules and `Content-Type: application/json`. A `Summary` is
`{id, title, story, author, createdAt, plays, completions, ratingAvg, ratingCount, myStars, mine, parts, goals}`:
`author` is the first word of the Google name plus the initial of the last word ("Ada L."; "Player" if there is no usable name; never the email),
`plays`/`completions` are *distinct players* who started/completed it, `ratingAvg` has one decimal (`null` without ratings), `myStars` is the caller's rating or `null`,
`mine` says whether the caller is the author, `parts` is the number of distinct part types and `goals` the number of checks.

| Request | Result |
| --- | --- |
| `POST /api/levels` `{spec}` | `201 {level: Summary}`; `400 {error}` malformed spec; `422 {error:"issues", issues:[string]}` verification failed; `409 {error:"limit"}` already 20 live levels; `429` |
| `PUT /api/levels/:id` `{spec}` | author only (others and unknown ids: `404 {error}`); same verification; updates in place, ratings are kept; `200 {level: Summary}` |
| `DELETE /api/levels/:id` | author only (`404` otherwise); deletes the level and its ratings (activity rows are kept); its report rows stay as history and the open ones are marked cleared (`delete`, no admin); `204` |
| `GET /api/levels?sort=popular\|new\|rating&limit=&offset=` | `200 {levels:[Summary]}`, live levels only. `limit` 1-50 (default 30, larger values are clamped), `offset` >= 0; bad `sort`/`limit`/`offset` give `400` |
| `GET /api/levels/:id` | `200 {level: Summary, spec, reviews:[{stars, review, author, at, mine}]}`; hidden levels are `404` except for their author |
| `PUT /api/levels/:id/rating` `{stars, review?}` | `200 {level: Summary}`; `403 {error:"own-level"}`, `403 {error:"play-first"}` (no `complete` activity by you for `U<id>`), `404`, `400` |
| `DELETE /api/levels/:id/rating` | `204` (also when there was nothing to delete) |
| `POST /api/levels/:id/report` `{reason}` | `204`; `403 {error:"play-history"}` unless you have at least one `complete` activity row (any level); `403 {error:"own-level"}` for the author; `404` for unknown/hidden levels; `400`. A second report on the same level while your earlier one is still open is silently ignored (`204`); once an admin has cleared it you may report again. Reports never hide a level by themselves. |
| `POST /api/activity` `{event, level, stars?}` | `204`; `400` |

Sorting: `popular` (default) = distinct players who started, then distinct completers, then average rating, then newest; `new` = newest first; `rating` = average rating (unrated last), then number of ratings, then players, then newest.

**Specs and verification.** A `spec` is the editor's `CustomSpec` `{id, title, story, duration, pulse, parts, wires, checks, issues?}`. The server validates it strictly and rebuilds a clean copy
(unknown fields, client `checks` and `issues` are dropped; `fixed`/`on` flags are dropped): the JSON is at most 100,000 characters; `title` is 1-60 characters after trimming, `story` at most 500, neither
may contain control characters (a story may contain newlines); `duration` is 1-20 seconds; at most 60 parts and 150 wires; every part `type` must exist in the part catalogue, `variant`/`rot` must be valid, part and wire ids are unique strings of at most 24 characters (`A-Za-z0-9_-`), and every wire must connect existing terminals.
It then re-runs the game's own code (`src/custom.ts`, imported directly: `recordChecks`, `specToLevel`, `selfTest`, with the editor's tolerance retries 1, 2, 3.5): it needs a pump and at least one pipe, must have at least one goal, nothing may burn out, and the author's own circuit must pass the recomputed goals. The stored spec carries the **server-recomputed** checks. The simulation is finite (<= 20 s of simulated time, <= 60 parts, a few tens of milliseconds), which together with the 10/hour limit keeps the CPU cost bounded; it runs on the request thread. `spec.id` is stored as sent; the community level id is the row `id` (`U<id>` in activity).

`PUT .../rating`: `stars` an integer 1-5; `review` optional, trimmed, at most 500 characters, no control characters (so no newlines); an empty review is stored as `NULL`. You cannot rate your own level and you must have a `complete` activity row for `U<id>`. It is an upsert (`created_at` is kept). `GET /api/levels/:id` returns the latest 50 ratings that have review text plus the caller's own rating even without text, newest (last update) first.

`POST /api/activity`: `event` is `start` or `complete`; `level` matches `^(L[0-9]{1,3}|U[0-9]{1,12}|C[0-9]{1,12}|sandbox|editor)$` (`L` built-in level, `U` community level, `C` the player's own local custom level, never uploaded); `complete` needs integer `stars` 1-3, for `start` `stars` is ignored (stored as `NULL`). Unknown `U` ids are accepted (the level may have been deleted). Rows are only appended, never deduplicated.

## Moderation

Moderate with the [Admin API](#admin-api) or, equivalently, with SQL (the examples below; SQL changes are not audited).

- Reports never hide anything automatically. Only players who have completed at least one level may report, and an admin decides. A report is never deleted by moderation: it is **open** until the level is hidden, deleted or the reports are ignored, then it is marked cleared (`cleared_at`, `cleared_action` = `hide`/`delete`/`ignore`, `cleared_by` = admin id, `NULL` when the author deleted their own level) and stays as history, with a snapshot of the level title. Unhiding a level does not touch reports.
- Only account deletion erases reports: the reports a deleted user made, and the reports about levels they authored.
- A hidden level disappears from `GET /api/levels`, is `404` for everyone but its author, cannot be rated or reported by others, and does not count towards the author's 20-live-level limit. The author can still see, edit and delete it. The author is not notified.
- Reports and their reasons are never shown to players, authors included; only you see them.

```sql
-- levels with open reports (most reported first)
SELECT l.id, l.status, l.title, u.email AS author, COUNT(*) AS reports, MAX(r.created_at) AS last_report
FROM level_reports r JOIN levels l ON l.id = r.level_id JOIN users u ON u.id = l.author_id
WHERE r.cleared_at IS NULL
GROUP BY l.id, l.status, l.title, u.email ORDER BY reports DESC, last_report DESC;
SELECT user_id, reason, created_at, cleared_at, cleared_action FROM level_reports WHERE level_id = 42 ORDER BY id;

-- all hidden levels
SELECT id, title, author_id FROM levels WHERE status = 'hidden';

-- hide and clear the open reports by hand (the API does this in one transaction and audits it)
UPDATE levels SET status = 'hidden' WHERE id = 42;
UPDATE level_reports SET cleared_at = 1700000000000, cleared_action = 'hide', cleared_by = 1 WHERE level_id = 42 AND cleared_at IS NULL;
```

### Querying activity

`activity.created_at` is milliseconds since the epoch; `level_key` is `L<n>`, `U<id>`, `C<id>`, `sandbox` or `editor`.

```sql
-- per user: distinct levels played and completed
SELECT user_id,
       COUNT(DISTINCT CASE WHEN event = 'start'    THEN level_key END) AS levels_started,
       COUNT(DISTINCT CASE WHEN event = 'complete' THEN level_key END) AS levels_completed,
       COUNT(*) AS events
FROM activity GROUP BY user_id ORDER BY levels_completed DESC;

-- per day (UTC): active players, starts, completions
-- MySQL:
SELECT DATE(FROM_UNIXTIME(created_at / 1000)) AS day, COUNT(DISTINCT user_id) AS players,
       SUM(event = 'start') AS starts, SUM(event = 'complete') AS completions
FROM activity GROUP BY day ORDER BY day;
-- SQLite:
SELECT date(created_at / 1000, 'unixepoch') AS day, COUNT(DISTINCT user_id) AS players,
       SUM(event = 'start') AS starts, SUM(event = 'complete') AS completions
FROM activity GROUP BY day ORDER BY day;

-- which built-in levels are hardest (starts per completion)
SELECT level_key, SUM(event = 'start') AS starts, SUM(event = 'complete') AS completions, AVG(stars) AS avg_stars
FROM activity WHERE level_key LIKE 'L%' GROUP BY level_key;

-- one player's history, with names (personal data: handle with care)
SELECT FROM_UNIXTIME(a.created_at / 1000) AS at, a.event, a.level_key, a.stars
FROM activity a JOIN users u ON u.id = a.user_id WHERE u.email = 'ada@school.org' ORDER BY a.id;
```

## Admin API

Everything under `/api/admin/*` is for administrators only: the people whose Google email is listed in **`ADMIN_EMAILS`**. There is no admin UI here; `GET /api/me` returns `user.isAdmin` so a client can show one.

**Who is an admin.** A signed-in user is an admin when their stored email (Google-verified at sign-in; unverified emails are refused) equals an entry of `ADMIN_EMAILS` (case-insensitive). It is evaluated on every request from the environment, there is no flag in the database and no endpoint that grants it: nobody can make themselves admin through the API, and removing an address and restarting revokes access immediately (existing sessions included). Emails come from Google, so the list is only as trustworthy as those accounts.

**Security notes.**

- Use the **real Google account addresses** of the administrators (the exact address Google reports, not an alias or a forwarding address) and **protect those Google accounts with 2-step verification**: whoever signs in to one of them can read every player's email and delete accounts.
- **Keep the list short** (one or two people). Review it when someone leaves. Changing it needs a restart.
- Admin routes need a session (`401 {"error":"Not signed in"}`), then admin (`403 {"error":"Admin only"}`). Mutating routes use the normal CSRF rules (`X-Requested-With: hydro`, Origin check, `Content-Type: application/json` for bodies). All responses are `Cache-Control: no-store`. Rate limit: 120 requests/min per admin (`429` + `Retry-After`).
- Admin data (emails, report reasons, counts) is never returned by non-admin routes. Admin endpoints return personal data (names, emails): do not copy it around carelessly; CSV exports are the easiest way to leak it.
- Every mutation is written to the `admin_log` audit table (below). Admins cannot delete themselves (`400 {"error":"self"}`) or another admin (`403`); to remove an admin account, take the address out of `ADMIN_EMAILS` first.

All ids are integers (`400 {error}` otherwise; unknown ids are `404 {error}`); `limit`/`offset` outside their range are `400` (not clamped). Timestamps are milliseconds since the epoch.

| Request | Result |
| --- | --- |
| `GET /api/admin/stats` | `{users, levelsLive, levelsHidden, ratings, reportsOpen, last24h:{starts, completes, activeUsers}, daily:[{day, starts, completes, users}], topLevels:[{level, starts, completes, players}]}`. `reportsOpen` = number of levels with at least one open report. `daily` = the last 30 UTC days ending today, oldest first, `day` is `YYYY-MM-DD`, days without activity are zeros. `topLevels` = top 20 activity keys (`L3`, `U12`, `sandbox`...) by distinct starters (all time; ties by starts, then key). `starts`/`completes` are event counts, `players` distinct starters. |
| `GET /api/admin/levels?status=all\|live\|hidden\|reported&limit=1-100 (50)&offset=` | `{levels:[Level], total}`; `reported` = at least one open report, most open reports first; otherwise newest first. |
| `GET /api/admin/levels/:id` | `{level: Level, spec, ratings:[{userId, name, email, stars, review, at}], reports:[{id, userId, name, email, reason, at, clearedAt, clearedAction, clearedBy, clearedByName}]}` (`reports` = every report for the level, open ones first, then cleared ones newest-cleared first; the `cleared*` fields are `null` while open, `clearedBy`/`clearedByName` also when the author deleted the level or the admin account is gone; `review` is `""` without text). |
| `POST /api/admin/levels/:id/status` `{status:"live"\|"hidden"}` | `200 {level}`. Setting `hidden` also marks the level's open reports cleared (`hide`); `live` leaves reports alone. A `clearReports` field is accepted and ignored. |
| `POST /api/admin/levels/:id/reports/resolve` `{action:"hide"\|"delete"\|"ignore"}` | Clears all open reports of the level in one transaction: `hide` hides the level, `delete` deletes the level and its ratings, `ignore` leaves the level as is. `hide`/`ignore` return `200 {level}`, `delete` returns `204`. `400` bad action, `404` unknown level, `409 {error:"no-open-reports"}`. |
| `GET /api/admin/reports?state=open\|cleared\|all (open)&limit=1-100 (50)&offset=` | `{reports:[{id, levelId, levelTitle, levelStatus:"live"\|"hidden"\|"deleted", userId, name, email, reason, at, clearedAt, clearedAction, clearedByName}], total}`, newest first. `levelTitle` is the live title, or the snapshot taken at report time once the level is gone. `name`/`email` are `null` if the reporter's account is gone (normally their reports are deleted with it). |
| `DELETE /api/admin/levels/:id` | `204`; removes the level and its ratings, marks its open reports cleared (`delete`); the report rows and activity rows are kept. |
| `DELETE /api/admin/levels/:id/ratings/:userId` | `204`; removes one (abusive) rating/review; `404` if there is none. |
| `GET /api/admin/users?q=&limit=1-100 (50)&offset=` | `{users:[{id, name, email, createdAt, lastLogin, isAdmin, levelsPublished, starts, completes}], total}`, newest account first. `q` (max 100 characters) is a case-insensitive substring of name or email, `%` and `_` are literal. `levelsPublished` counts all the user's levels (live and hidden); `starts`/`completes` are activity event counts. |
| `DELETE /api/admin/users/:id` | `204`; same cascade as `DELETE /api/me` (saves, sessions, levels with their ratings and the reports about them, own ratings, the reports they made, activity). `400 {error:"self"}` for yourself, `403 {error:"Cannot delete another admin"}`, `404`. |
| `GET /api/admin/activity?user=&level=&event=start\|complete&from=&to=&limit=1-500 (100)&offset=` | `{rows:[{id, userId, name, email, event, level, stars, at}], total}`, newest first; `from`/`to` are inclusive ms timestamps, `level` an activity key. `name`/`email` are `null` for rows of an account that no longer exists. |
| `GET /api/admin/activity?...&format=csv` | Same filters, `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="hydro-activity.csv"`, header row `id,userId,name,email,event,level,stars,at`, CRLF lines, newest first, at most **50,000 rows** (`limit` is ignored, `offset` is honoured so you can page). Cells are quoted when needed (`"`, `,`, newlines) and cells starting with `=`, `+`, `-`, `@`, tab or CR get a leading `'` so spreadsheets do not run them as formulas. |
| `GET /api/admin/log?limit=1-200 (50)&offset=` | `{entries:[{id, adminId, adminName, adminEmail, action, target, detail, at}], total}`, newest first. Name/email are `null` if the admin's account was deleted. |

`Level` = `{id, title, story, status, createdAt, author:{id, name, email}, plays, completions, ratingAvg, ratingCount, reportCount}` (`reportCount` = open reports only; `plays`/`completions` are distinct players, `ratingAvg` has one decimal or `null`).

### Audit log

Table `admin_log(id, admin_id, action VARCHAR(40), target VARCHAR(80), detail VARCHAR(500), created_at)`, written in the same transaction as the change, for every successful mutating admin action:

| `action` | `target` | `detail` (examples) |
| --- | --- | --- |
| `level.status` | `level:12` | `hidden`, `hidden; reports cleared`, `live` |
| `level.reports` | `level:12` | `hide; 3 reports cleared`, `ignore; 1 report cleared`, `delete; 2 reports cleared; "Title" by author@example.org` |
| `level.delete` | `level:12` | `"Title" by author@example.org` |
| `rating.delete` | `level:12` | `rating by user:7` |
| `user.delete` | `user:7` | `deleted player@example.org` |

`admin_id` is a plain number (no foreign key): deleting an account, including `DELETE /api/me` by an admin themselves, never erases log rows. Details may contain the affected user's email (the table is admin-only) and never contain secrets or tokens. Refused or failed requests are not logged. Rows are never pruned automatically.

```sql
-- latest admin actions, with the admin's email (NULL if that account is gone)
SELECT g.id, g.created_at, u.email AS admin, g.action, g.target, g.detail
FROM admin_log g LEFT JOIN users u ON u.id = g.admin_id ORDER BY g.id DESC LIMIT 50;
-- everything one admin did / everything done to one level
SELECT * FROM admin_log WHERE admin_id = 1 ORDER BY id;
SELECT * FROM admin_log WHERE target = 'level:12' ORDER BY id;
-- MySQL: readable time
SELECT FROM_UNIXTIME(created_at / 1000) AS at, action, target, detail FROM admin_log ORDER BY id DESC;
-- SQLite: readable time
SELECT datetime(created_at / 1000, 'unixepoch') AS at, action, target, detail FROM admin_log ORDER BY id DESC;
```

## Data and privacy: exactly what is stored

From Google (on sign-in, refreshed each time): the account's stable id (`sub`), **email address**, **display name**, and **profile picture URL**. Nothing else from the Google token is kept, and the ID token itself is never stored.

`users`: `id`, `sub`, `email`, `name`, `picture`, `created_at`, `last_login`.
`sessions`: SHA-256 hash of the session token, `user_id`, `created_at`, `expires_at`. (No IP address, no user agent.)
`saves`: `user_id`, `save_key`, `save_value` (the game's own JSON, as sent by the client), `updated_at`.
`levels`: `author_id`, `title`, `story`, `spec` (the verified level JSON), `status` (`live`/`hidden`), `created_at`, `updated_at`. Published levels are visible to every signed-in player; other players see only the author's first name and last initial, never the email, picture or account id.
`ratings`: `level_id`, `user_id`, `stars`, optional `review` text (shown to other players with the reviewer's first name and last initial), `created_at`, `updated_at`.
`level_reports`: `id`, `level_id`, `user_id`, `reason` (<= 200 characters, visible only to the operator), `created_at`, `level_title` (snapshot, so history survives deletion), `cleared_at`/`cleared_action`/`cleared_by` (`NULL` while open). Schema v4 replaced the old `reports` table (one row per level and user): existing rows were copied over as open reports.
`admin_log`: `admin_id` (a plain number), `action`, `target`, `detail`, `created_at` - see [Audit log](#audit-log).
`activity`: one row per `start`/`complete` event: `user_id`, `event`, `level_key`, `stars` (completion only), `created_at` (millisecond timestamp). Only signed-in play is logged, only these fields, and nothing that identifies the device.

Not stored: IP addresses (only held in memory for rate limiting, minute by minute), request logs, analytics, passwords, Google tokens. The server writes no access log by itself; your reverse proxy may.

Retention: there is no automatic expiry. Levels, ratings, reports (cleared ones too) and activity are kept until the account is deleted (or you delete them with SQL); `activity` grows with every level start and completion, so prune it if you need to, e.g. `DELETE FROM activity WHERE created_at < <cutoff ms>`. Activity rows of a *deleted level* are kept (they hold no content), but they are still tied to their user and go with the account.

Deletion: `DELETE /api/me` permanently removes the user row, all their saves and all their sessions, their levels (with everyone's ratings and the reports about them), their ratings, the reports they made on other levels and all their activity rows. Cleared reports about a level that was deleted by an admin or its author stay until the reporter deletes their account. Logging out removes only the current session. Names and pictures belong to children in a school setting: consider `ALLOWED_EMAIL_DOMAINS` to restrict sign-in to your school, and tell players what is stored.

## Tests

```sh
npx vitest run test/server            # (admin.test.ts covers the admin API) SQLite in memory (levels.verify.test.ts mocks the simulator to cover the "unsolvable" path), fake Google verifier, real HTTP
npx vitest run --coverage             # whole repo, with thresholds
TEST_MYSQL_URL='mysql://hydro_test:pw@127.0.0.1:3306/hydro_test' npx vitest run test/server/mysql.integration.test.ts
```

The MySQL integration test **drops and recreates the tables** of the database in the URL and refuses to run unless the database name contains `test`.

### Development: admin without sign-in

When `NODE_ENV` is not `production`, `HOST` is loopback (the default), `ADMIN_EMAILS` is empty and `ADMIN_DEV` is not `0`, `/api/admin/*` accepts requests from this machine without a session (as the built-in "Dev admin", id 0, audited like any admin) and `/api/config` reports `adminDev: true`. The bypass is also off whenever `TRUST_PROXY` is set or `ADMIN_EMAILS` has any text (even a mistyped address). Requests carrying `X-Forwarded-For`/`X-Real-IP`/`Forwarded`, or whose `Host` header is not `localhost`/`127.0.0.1`/`[::1]` (DNS-rebinding pages), are treated as remote and need a real admin session. `npm run dev` hosts the API inside Vite via `build-tools/devapi.ts`.
