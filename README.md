# Hydro-Electric ⚡💧

A puzzle game that teaches electronics through water. Wires are pipes, batteries are pumps,
resistors are narrow necks, capacitors are rubber-walled tanks, inductors are flywheels.
Build circuits by drag and drop; every challenge is a real circuit, solved by a real simulator.

```
npm install
npm run dev        # play at http://localhost:5173
npm run build      # typecheck + production build into dist/
npm run verify     # headless test: every level's reference solution must pass,
                   # every "decoy" (a plausible wrong answer) and an empty board must fail
npm test           # vitest unit + UI tests (jsdom, canvas stubbed)
npm run test:coverage   # same, with a coverage report; fails below 99% statements/lines/functions
```

## The website

```
index.html          landing page (live hero circuit)
play/index.html     the game
guide/index.html    parts guide, built from the game's own part docs (src/docs.ts)
science/index.html  the science explained, incl. where the water analogy breaks down
about/index.html    teachers & parents, level outline, accessibility, privacy, FAQ
public/404.html     not-found page (self-contained)
```

Pages share `src/site.css`; `src/site.ts` fills the dynamic regions (guide cards, big ideas, level list, hero animation).
Links are relative and the build uses `base: './'`, so the site can be hosted at the root of a domain or in a sub-folder.
Deploy the contents of `dist/` to any static host.

Development shortcut: `?demo=9` loads level 9 with its reference solution built (add `&run=1` to start the test). It only works in development builds and is ignored in production.

## How it works
| File | Purpose |
|------|---------|
| `src/sim.ts` | Circuit solver: Modified Nodal Analysis, backward-Euler time steps, Newton iteration for diodes/Zeners/MOSFETs |
| `src/circuit.ts` | Compiles the board (parts + pipes) into a netlist; lamp/LED burn-out, switch arcing; scripted test scenarios and traces |
| `src/parts.ts` | Part catalogue, sizes (variants), terminals and geometry |
| `src/render.ts` | Cartoon canvas drawing: pressure-coloured pipes, droplets, animated parts |
| `src/game.ts` | Board interaction: drag/drop, pipe laying, tooltips, running tests |
| `src/levels.ts` | The 16 levels + sandbox, with objectives, scenarios and reference solutions |
| `src/docs.ts` | Parts guide and "big ideas" text |
| `src/main.ts` | Screens, tray, side panel, modals, progress (saved in localStorage) |

## Parts and their real behaviour
| Water | Electronics | Behaviour modelled |
|---|---|---|
| Pump | Battery (3/6/9/12 V, 2 Ω internal) | Thevenin source |
| Piston pump | AC supply | sine source, 0.5–2 Hz |
| Constriction (10 Ω–100 kΩ) | Resistor | V = IR; narrower neck in the drawing as R grows |
| Adjustable constriction | Rheostat 20–500 Ω | dial changes R |
| Rubber-wall tank (10 µF–100 mF) | Capacitor | I = C dV/dt; bigger tank, bigger store |
| Flywheel turbine (5–100 H) | Inductor (with winding resistance) | V = L dI/dt; heavier wheel, slower change |
| Check valve | Diode | Shockley equation (~0.7 V) |
| Glow valve | LED | ~1.9 V drop, 20 mA rated, pops at 60 mA |
| Pressure relief valve | Zener 3.3/5.1/6.8 V | reverse breakdown regulation, burns at 1 W |
| Water-wheel lamp | 6 V 0.6 W bulb | glows with power, burns out above 1 W |
| Turbine motor | R + L motor | back-spike when switched off (flyback) |
| Tap / push button | Switch / button | sparks if opened with a huge L·dI/dt spike |
| Pilot valve | N-MOSFET | square-law, 2 V threshold, gate capacitance |
| Pressure gauge / flow meter | Voltmeter / ammeter | high / low impedance |

Pipe **colour** = pressure (voltage). **Droplet speed** = flow (current).

## Ideas for next steps
Transformer (gearbox), PNP/NPN BJT, variable AC frequency, level editor, and a seeded "daily challenge".

## Accounts and saved progress (optional)

Without a server the game saves to the browser's local storage. With the Node server in `server/`, players can
sign in with Google and their progress follows them between devices.

```
npm run build
GOOGLE_CLIENT_ID=<your OAuth web client id> npm run server    # SQLite at ./data/hydro.sqlite, http://127.0.0.1:3000
```

Production uses `npm start` with `DATABASE_URL=mysql://user:pass@host:3306/db` (see `server/README.md` for every
environment variable, MySQL notes, proxy settings and the security model). For development run `npm run server`
alongside `npm run dev` (Vite proxies nothing by default; set `STATIC_DIR` and browse the server's port, or run `npm run build -- --watch`).
Add your site's address as an authorised JavaScript origin on the Google OAuth client.

## Admin area

**Reports:** signed-in players who have completed at least one level can report a community level. Nothing is hidden automatically: reports go to the admin **Reports** tab, where an admin chooses to *hide* the level, *delete* it, or *ignore* the reports. Whichever they choose, the reports are kept and marked cleared (with what was done, by whom and when), so there is always a history.

`/admin/` is a dashboard for moderators: statistics, community levels (hide, unhide, delete, read reports and reviews), players, the activity log (filterable, CSV export) and an audit log of every admin action.

**Who is an admin** is set in `config/admin.json` (`{ "adminEmails": ["you@example.com"] }`) and/or the `ADMIN_EMAILS` environment variable (comma or space separated, case-insensitive), e.g. `ADMIN_EMAILS="you@example.com, friend@example.com"`. It is matched against the Google-verified email on every request, so there is no admin flag in the database to tamper with, nothing in the API can grant admin rights, and removing an address and restarting revokes access straight away. Use Google accounts with 2-step verification and keep the list short.

**Local development without signing in:** `npm run dev` runs the API inside Vite (no second server), and `/admin/` opens straight to the dashboard, with a warning banner, when *all* of these hold: `NODE_ENV` is not `production`, `HOST` is `127.0.0.1`, `localhost` or `::1` (the default), `ADMIN_EMAILS` is empty, and the request comes from this machine (not via a proxy: any `X-Forwarded-For`/`Forwarded` header turns it off). Actions are logged as "Dev admin". Set `ADMIN_DEV=0` to switch it off. `npm start` sets `NODE_ENV=production`, and setting `ADMIN_EMAILS` also turns it off, so a real deployment always requires a signed-in admin. The same rule applies to `npm run server` locally.

The page is excluded from search engines (`noindex`, `Disallow: /admin/`). Signed-in admins get an "Admin" button in their account dialog.

## Page generators

The static pages (home, guide, science, about, admin) are produced by `npm run pages` (see `tools/pages/README.md`). Edit the generators, not the HTML.

## Accessibility

The board has a keyboard and screen-reader panel under it (parts and pipes listed in words, with buttons to add,
move, turn, remove and connect), board shortcuts (`[` `]` select, arrows move, `R`, `Delete`, `Space`) and
properly labelled, focus-trapped dialogs.

## Tests and CI

- `npm test` / `npm run test:coverage`: unit tests (game, simulator, site, server on SQLite).
- `npm run test:e2e`: Playwright browser tests in `e2e/` (desktop and phone) against `e2e/server.ts`, a test-only server
  with a fake Google verifier. Locally it uses installed Chrome; CI installs Chromium.
- `TEST_MYSQL_URL=mysql://…/some_test_db npx vitest run test/server/mysql.integration.test.ts` runs the real-MySQL suite.
- `.github/workflows/ci.yml` runs typecheck, level verification, coverage, build, e2e and MySQL.
- `SITE_URL=https://example.com npm run build` also writes `sitemap.xml`, `robots.txt` and canonical/`og:url` tags.

## Changing the game's content

Levels, part names and descriptions, and the lesson cards are plain JSON in `config/` (see `config/README.md`). Numbers such as the level count are derived from it everywhere.
