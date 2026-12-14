# System page: who sees this system

Date: 2026-12-14 · Branch: `feat/system-vision-tables` · Status: approved by the owner on 2026-12-14, implemented on this branch

## Intent

On a system page (`/Game/Map/SolarSystem/{id}`) a member cannot tell who is watching that
system. The hub already knows the vision rule and most of the inputs, but only answers the
question for one alliance at a time through `!vision` on Discord. A member planning a
launch or a colony needs the answer where they are looking: on the system page itself.

The panel answers one question: **how many players see this system, and how sure are we?**

## Goals

- Three collapsible tables at the bottom of the system page, under the "Add a system plan"
  button, each with a count in its header:
  - **red**: foreign players whose vision reaches the system and whose biology we know
  - **yellow**: foreign players who may see it, where biology is not known for certain
  - **green**: friendly players who see it
- A one-line headline above the tables with the three counts.
- Everyone at biology 25 or above is listed on every system: that level opens the whole map.

## Non-goals

- No new request to the game. The panel reads what the Galaxy and Players buttons already
  stored. The rate limit and the API budget are untouched.
- No background scraper. Data is as fresh as the last member tap.
- No change to `!vision`, the galaxy map vision layer or the Biology threat pills.
- No RedZone rules.

## Anti-goals

- A third copy of the vision rule. `public/js/utils/vision-model.js` stays the only place
  that says how far a biology level sees.
- A red table that guesses. Red means a recorded biology reading that reaches; anything
  that only reaches by a science ceiling is yellow.
- A silent gap. A player the hub cannot place is counted in a footer line, not dropped.

## Decisions made by the owner

| Question | Answer |
|---|---|
| Who is green? | Own alliance plus the Admin "allied" list (`friendlyAllianceTags()`) |
| Player has intel, recorded biology does not reach, but the public science level is above the highest science on record | Yellow, marked as outdated intel |
| Origin unknown | Use what the Galaxy and Players buttons stored. When the origin is missing, estimate it; for safety the nearest system the player holds may be assumed |
| No intel | Use the public science level as the biology ceiling |

## Approaches

1. **Server computes, page renders (chosen).** A new `GET /hub-api/intel/system-vision/:systemId`
   classifies every player and returns three lists. The page only draws them. The rule is
   tested in Node, the roster's intel never leaves the server in bulk, and the same answer
   is available to any later caller (Discord, the map).
2. **Page computes.** The page fetches the whole player roster and runs `AWVision` in the
   browser. Rejected: it ships every player's sciences to every system page, and the
   classification would live in `page-injections.js`, which has no Node test.
3. **Extend the system-plan endpoint.** One request instead of two. Rejected: it ties this
   panel to the system-plan toggle and to an admin feature, and mixes two topics in one
   response.

## The rule

All of it lives in a new server module, `src/utils/system-vision.js`, composed from
existing pieces so that no rule is written a second time:

- `vision-model.js`: `bioNeededFor`, `systemDistance`, `WHOLE_MAP_BIOLOGY`, `isCoordinate`
- `threat-vision.js`: `resolveThreatOrigin` (game origin, then the estimate)
- `battle-model.js`: `hasCurrentIntel` (intel recorded after the account's last restart)
- `intel-freshness.js`: `scienceLag` (how far the recorded sciences are behind)

It does not call `coverage()`, which drops players without coordinates even at biology 25,
and it does not reuse `getThreatPlayersBy*`, which are capped at 25 rows, relative to the
viewer's biology and exclude the viewer's alliance.

### 1. Who is considered

Every row in `players` except resigned accounts. An account counts as resigned when
`joined = 'N/A'`, the game's own marker and the only one present once the per-player API
call stops answering for it, or when `resigned_at` is set and no later Joined date
contradicts it. `resigned_at` is written only by that API call and nothing clears it when
an account comes back, so a Joined date after the stamp means a new life and the player is
listed. Filtering on the stamp alone would hide returned players *(author's call, see
below)*.
The viewer is included and lands in green like any other member.

### 2. Radius and how sure it is

"Current intel" means `hasCurrentIntel(row)` is true. The raw `has_intel` flag is not
enough: it survives until a restart is confirmed, and `invalidateIdentityStmt` clears the
flag without clearing `biology`, so a leftover number can belong to a previous life of the
account.

| Case | Radius | Certainty |
|---|---|---|
| current intel and `biology > 0` | `biology` | confirmed |
| current intel, `biology > 0`, `scienceLag(row) > 0` | `biology`; `science_level` as a ceiling only when the recorded biology does not reach | outdated |
| no current intel, or intel without a biology reading, and `science_level > 0` | `science_level` as a ceiling | unscanned |
| neither a usable biology nor a science level | none | counted as unplaced |

Biology does not go down within one life of an account. So a recorded biology that
reaches still reaches when the report is outdated: that player is confirmed, and only a
recorded biology that falls short is replaced by the ceiling.

**Friendly players have a second source.** A hub member's own Science page read
(`science_research.levels_json`, with `observed_at`) is a real biology reading even when
nobody has intel on them, which is the usual state of a member's `players` row. For a
friendly player the confirmed biology is the higher of the current-intel `biology` and the
Biology level in that read, ignoring a read older than the account's last restart. Without
this, most members would be green only "by science level" and the panel would disagree
with `!vision`.

Known limit: `scienceLag` only notices growth of the player's highest science. A player
whose biology grew while another science stayed highest still looks current. The intel
age shown on each row is what tells the reader how far to trust it.

### 3. Where their vision is measured from

1. **Game origin**: `origin_system` with coordinates, as the Players button stored it.
   Certain.
2. **Likely origin**, when the game origin is missing:
   - `home_system_id`, the top planet on the player's scraped profile, when a profile
     scrape recorded one;
   - otherwise the system of the player's largest planet on the hub's map. This is the
     existing estimate in `THREAT_ORIGIN_JOINS`, right 34 times out of 34 against known
     origins.

   The new query feeds whichever of the two exists into the `est_origin_*` columns, so
   `resolveThreatOrigin` serves steps 1 and 2 unchanged.
3. **Nearest holding**, also only when the game origin is missing: the system the player
   holds that is closest to the system being viewed. This is the safe assumption, not the
   likely one.
4. No origin, no home and no planets on record: unplaced.

At radius 25 or more none of this matters: the player sees the whole map and is listed
even when unplaced.

### 4. Which table

`reaches(from)` means `radius >= bioNeededFor(distance(from, system))`. The first matching
row wins.

| # | Player | Condition | Table | Note on the row |
|---|---|---|---|---|
| 1 | friendly | confirmed radius ≥ 25, or reaches from the game origin or the likely origin, by a confirmed radius | green | |
| 2 | friendly | reaches the same way by a ceiling only (ceiling ≥ 25 included) | green | "estimated from science level" |
| 3 | foreign, confirmed | radius ≥ 25, placed or not | red | "sees the whole map" |
| 4 | foreign, confirmed | reaches from the game origin | red | |
| 5 | foreign, confirmed | reaches from the likely origin | red | "origin estimated" |
| 6 | foreign, confirmed | reaches only from the nearest holding | yellow | "if their origin is {system}" |
| 7 | foreign, outdated | recorded biology reaches from none of the three places; the ceiling is ≥ 25 or reaches from the game origin, the likely origin or the nearest holding | yellow | "intel outdated" |
| 8 | foreign, unscanned | ceiling ≥ 25, placed or not | yellow | "may see the whole map" |
| 9 | foreign, unscanned | ceiling reaches from the game origin, the likely origin or the nearest holding | yellow | "biology never scanned" |
| 10 | anyone | placed, does not reach | not listed | |
| 11 | anyone below 25 | unplaced, or no radius at all | not listed | counted in the footer |

Rows 3 to 6 apply to an outdated report as well, as long as the recorded biology itself
reaches.

For friendly players the nearest-holding assumption is not used: it exists to fail toward
warning, and a green row that is only a precaution would overstate our own coverage.

Foreign means every tag that is not friendly, neutral players included.

## What the member sees

Collapsed by default, same look and the same click-to-expand as the system-plan panel:

```
[ Add a system plan ]                                  (admins only, existing)

Vision on this system: 3 confirmed · 5 possible · 4 friendly

▸ Sees this system (3)                                  red border
▸ May see this system (5)                               yellow border
▸ Friendly vision (4)                                   green border
2 players could not be placed (no origin, no planets on record).
```

Expanded table columns: Player (link to the profile) · Alliance · Bio · Needs · Intel from · Note.

- **Bio** is the recorded level for confirmed rows and `≤ N` for a ceiling.
- **Needs** is the biology required from that player's origin, or `whole map`.
- Rows are sorted by margin, most comfortable first, then by name.
- An empty table still shows its header with `(0)` and expands to "nobody".
- Labels are English, like the rest of the injected game-page extras.

Placement: the panel always ends up below the system-plan block. The plan panel inserts
itself directly after the timers `.col`; the vision panel inserts after `#aw-system-plan`
or `#aw-system-plan-add` when one exists, otherwise after the timers `.col`. Either
arrival order then gives the same result, including a plan re-render after save.

The panel is visible to every logged-in member, not only admins, and has its own switch in
Settings (`inject.systemVision`, group `systems`, on by default). It is a preference, not
a shared data feed, so it is gated.

## Pieces

New files:

| File | Role |
|---|---|
| `src/utils/system-vision.js` | Pure classification: rows in, `{ confirmed, possible, friendly, unplaced }` out |
| `src/utils/system-vision.test.js` | One case per numbered row of the table above, plus leftover biology after a restart and intel without a biology reading |
| `public/js/utils/system-vision-panel.js` | Dual-runtime HTML builder, global `AWSystemVisionPanel`, no `import`/`export` |
| `src/utils/system-vision-panel.test.js` | Counts, empty tables, escaping of player names, notes |

Changed files:

| File | Change |
|---|---|
| `src/repositories/players.js` | Append `getSystemVisionCandidates()`: every player with tag, the six sciences, `science_level`, `has_intel`, `intel_updated_at`, `joined`, `battle_race_not_before`, the origin columns (home system first, largest planet second, as `est_origin_*`), the member's own `science_research` read where one exists, and a second query for the distinct systems each player holds |
| `src/routes/intel.js` | `GET /intel/system-vision/:systemId`, `requireAuth`; friendly tags from `friendlyAllianceTags()` |
| `public/js/core/page-injections.js` | `initSystemVision()`: fetch, insert, toggle, the same data-key skip as `initSystemPlan()` |
| `public/js/core/spy.js` | The gated call next to `initSystemPlan()`, `enabled('inject.systemVision')` on the same line |
| `public/js/utils/hub-settings.js` | One `inject('systemVision', 'systems', …)` entry |
| `scripts/seed-dev-galaxy.js` | Foreign players with and without intel, so all three tables show without live data |

No schema change. `trasher-is/awt` and `holi87/awt` both had zero open pull requests on
2026-12-14, so the file set is free.

## Calls made by the author, open to correction

- Resigned players are left out: `joined = 'N/A'`, or `resigned_at` with no later Joined date.
- A member's own Science page read counts as a confirmed biology for green.
- An outdated report whose recorded biology still reaches stays red.
- A confirmed player placed only by the nearest-holding assumption goes to yellow, not red.
- The viewer counts as friendly vision.
- Empty tables are shown with `(0)` instead of being hidden.
- Unplaced players get a footer count, not rows.
- The response is not cached. Measured on a scratch database with 1200 players and 4800
  planets: 6 ms median for both queries and the classification.

## Left to the builder

- Exact markup and colours, following `system-plan-panel.js`.
- Wording of the notes.
- Whether the two repository queries are better as one.
- Fixture names: invented only, as `AGENTS.md` requires.

## Proof before the pull request

- `npm test` passes, including the source-scanning suites for hub settings and view hooks.
- The panel is checked in the browser against `node scripts/seed-dev-galaxy.js` data: all
  three tables populated, a system with nobody in range, a member without admin rights.
