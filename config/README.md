# Game content

Everything a designer or teacher might want to change lives here, with no code changes needed.

| File | What it holds |
| --- | --- |
| `levels.json` | Every level (and the sandbox): title, emoji, story, "what you learned", the locked parts, the parts handed to the player, the goals, the test scenario, the reference solution and the wrong answers that must fail. Levels are numbered by their position in the list, and every page that quotes the number of levels (`%LEVEL_COUNT%` in the HTML) reads it from here. |
| `parts.json` | Every component: its water-world name (`name`), real name (`elec`), tray blurb, colour, connectors (`terms`), sizes (`variants`) and the wording on its guide card (`docs`: water, elec, rule, sizes, real, fun, symbol). `order` is the order parts appear in the tray and guide. |
| `lessons.json` | The "big ideas" cards on the guide page. |

After editing, run `npm run verify` (every level must be solvable and every wrong answer must fail) and `npm test`
(the config tests check part names, sizes, connectors and goal kinds).

## Level format (`levels.json`)

```jsonc
{ "id": 2, "title": "Tap Tap", "emoji": "🚰", "story": "…", "learn": "…",
  "newParts": ["switch"],                       // parts shown as icons on the About page and in the intro
  "fixed":     [ { "id": "pump", "type": "pump", "x": 3, "y": 5, "rot": 1, "variant": 1, "fixed": true } ],
  "inventory": [ { "type": "switch", "variant": 0, "n": 1 } ],     // what the player may place
  "objectives": [ { "text": "Lamp is OFF while the tap is shut", "kind": "within", "id": "lamp", "key": "b", "t0": 0.4, "t1": 0.9, "lo": 0, "hi": 0.08 } ],
  "scenario":  { "duration": 3.5, "phases": [ { "at": 0, "sw": { "*": false } }, { "at": 1, "sw": { "*": true } } ] },
  "solution":  { "parts": [ … ], "wires": [ ["pump.0", "s.0"] ] },  // "part.connector"
  "decoys":    [ { "parts": [ … ], "wires": [ … ], "why": "…" } ] }  // circuits that must FAIL
```

Measurements (`key`): `v` pressure across the part (volts), `i` flow (amps), `b` lamp/LED brightness (0–1), `vg` gate/base pressure.
Brightness guides: lit ≥ 0.6, dark ≤ 0.08, never above 1.3.

### Goal kinds

| `kind` | Passes when |
| --- | --- |
| `within` | the measurement stays between `lo` and `hi` for the whole window `t0`–`t1` seconds |
| `absWithin` | the size of the measurement (ignoring sign) stays between `lo` and `hi` |
| `mean` | the average over the window is between `lo` and `hi` |
| `all` | every goal in `of: [ … ]` passes |
| `oneWay` | the current through `id` never changes direction |
| `oneWayFlow` | the current is one-way and at least `minFlow` in some direction |
| `maxAbs` | the measurement never exceeds `max` in size |
| `bothHalves` | an AC supply (`supply`) swings past ±`threshold` volts and `id` carries at least `minFlow` amps one way throughout (`minSamples` samples each half) |

## admin.json

`{ "adminEmails": ["you@example.com"] }` lists the Google accounts that can use `/admin/`. It is combined with the `ADMIN_EMAILS` environment variable (either is enough). Leave the list empty during local development and `/admin/` opens without sign-in; once it has an address (or `ADMIN_EMAILS` is set) a real admin sign-in is required. The file is read when the server starts, so restart after editing. Use `ADMIN_CONFIG=/path/to/admin.json` to keep it elsewhere.
