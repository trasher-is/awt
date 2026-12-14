# System Vision Tables Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show on every system page who sees that system, in three collapsible tables: confirmed (red), possible (yellow), friendly (green).

**Architecture:** The server classifies every player in a pure module and serves the result from one new GET route. A dual-runtime module turns that result into HTML. The injected page code only fetches, inserts and toggles.

**Tech Stack:** Node.js, Express, better-sqlite3, vanilla browser JS. Tests are plain scripts with an `ok(name, cond, detail)` helper, discovered by `src/utils/run-tests.js`.

**Spec:** `docs/superpowers/specs/2026-12-14-system-vision-tables-design.md`

## Global Constraints

- No new request to the game. Nothing here calls `gameFetch` or `/api/v1`.
- `public/js/utils/*` modules take no `import`/`export`: UMD wrapper, global on `globalThis`.
- The vision rule is not rewritten. Use `bioNeededFor`, `systemDistance`, `isCoordinate`, `WHOLE_MAP_BIOLOGY` from `public/js/utils/vision-model.js`, `resolveThreatOrigin` from `src/utils/threat-vision.js`, `hasCurrentIntel` from `public/js/utils/battle-model.js`, `scienceLag` from `public/js/utils/intel-freshness.js`.
- `src/database.js` is not touched: no schema change.
- Fixtures use invented names only. No captured game data.
- UI labels are English.
- A new game-page extra is listed in `INJECTIONS` and gated in `runViewHooks()` with `enabled('inject.systemVision')` on the same line as the call.
- Branch `feat/system-vision-tables`. No merge to `main`; the pull request is the last step.

## Review Focus

- A system with no coordinates on record: the route answers `known: false` and the page draws nothing. Test in Task 2.
- A player name containing `<`, `&` or quotes: escaped in the table. Test in Task 3.
- A player whose origin coordinates are `null` or `''`: never treated as `0,0`. Test in Task 1.
- A malformed `science_research.levels_json`: the route still answers 200. Test in Task 2.
- A friendly tag stored in lower case, or a player with no alliance: matched without regard to case; no alliance is foreign. Test in Task 1.

---

### Task 1: The classification rule

**Files:**
- Create: `src/utils/system-vision.js`
- Test: `src/utils/system-vision.test.js`

**Interfaces:**
- Consumes: the helpers named in Global Constraints.
- Produces: `classifySystemVision({ system, players, holdings, friendlyTags })` returning `{ confirmed, possible, friendly, unplaced }`.
  - `system`: `{ id, x, y }`.
  - `players`: rows with `player_id, name, ally_tag, biology, economy, energy, mathematics, physics, social, science_level, has_intel, intel_updated_at, joined, battle_race_not_before, origin_system, origin_x, origin_y, est_origin_system, est_origin_x, est_origin_y, own_biology, own_biology_at`.
  - `holdings`: rows `{ player_id, id, name, x, y }`, one per system a player holds.
  - `friendlyTags`: `Set` of upper-case tags.
  - Each output row: `{ player_id, name, ally_tag, bio, ceiling, recordedBio, needed, wholeMap, note, noteSystem, intel_updated_at, margin }`. `ceiling` is `true` when `bio` is a science ceiling. `needed` is `null` when the player is unplaced. `note` is one of `null`, `'whole-map'`, `'may-whole-map'`, `'origin-estimated'`, `'nearest-holding'`, `'intel-outdated'`, `'never-scanned'`, `'by-science'`. `noteSystem` is `{ id, name }` for `'nearest-holding'`, else `null`. `margin` is `bio - needed`, or `bio - 25` when `needed` is `null`.
  - Each list is sorted by `margin` descending, then `name`.
  - `unplaced` counts players below 25 that have no place to measure from, and players with no radius at all.

- [ ] **Step 1: Write the failing test.** One block per numbered row of the spec's "Which table" table (rows 1 to 11), each asserting the list the player lands in and its `note`. Use a target system at `(0, 0)` and players at distances 3, 10 and 40. Add these cases:
  - leftover biology: `has_intel: 0, biology: 30, science_level: 4`, 10 squares away, lands nowhere;
  - restart: `has_intel: 1, biology: 30, joined: '2026-12-01', intel_updated_at: '2026-11-01 00:00:00'`, `science_level: 4`, lands nowhere;
  - intel without biology: `has_intel: 1, biology: 0, science_level: 12`, 10 squares away, lands in `possible` with `'never-scanned'`;
  - outdated but still reaching: `biology: 12`, sciences all 12, `science_level: 15`, 10 squares away, lands in `confirmed`;
  - member's own read: friendly, `has_intel: 0, own_biology: 14, science_level: 20`, 12 squares away, lands in `friendly` with `ceiling === false`;
  - null and `''` origin coordinates with radius 5: counted in `unplaced`, in no list;
  - lower-case tag `'synt'` against `new Set(['SYNT'])` is friendly; `ally_tag: null` is foreign;
  - a holding in the viewed system itself (distance 0) with `science_level: 1`: `possible`;
  - sort order: two confirmed players, margins 5 and 2, come out in that order.

- [ ] **Step 2: Run it.** `node src/utils/system-vision.test.js` fails with "Cannot find module './system-vision'".

- [ ] **Step 3: Implement `classifySystemVision`.** Per player:
  - `friendly` = tag upper-cased is in `friendlyTags`.
  - `intelBio` = `biology` when `hasCurrentIntel(row)` and `biology > 0`, else 0.
  - `ownBio` (friendly only) = `own_biology` when positive and `hasCurrentIntel({ has_intel: 1, joined, battle_race_not_before, intel_updated_at: own_biology_at })`, else 0.
  - `confirmedBio` = the higher of the two.
  - `outdated` = `intelBio > 0` and `scienceLag(row) > 0`.
  - `ceiling` = `science_level` when `confirmedBio === 0`; `science_level` when `outdated`; else 0.
  - Places: `resolveThreatOrigin(row)` gives the game origin (`source === 'game'`) or the likely origin (`'estimated'`). The nearest holding is the closest row in `holdings` for that player, used only when the source is not `'game'` and only for foreign players.
  - Then apply the spec's table top to bottom; the first matching row wins.

- [ ] **Step 4: Run it.** `node src/utils/system-vision.test.js` ends with `0 failed`.

- [ ] **Step 5: Commit** `src/utils/system-vision.js` and its test.

### Task 2: Queries and the route

**Files:**
- Modify: `src/repositories/players.js` (append after the threat queries; add both names to `module.exports`)
- Modify: `src/routes/intel.js` (new route after the `/intel/bio-threats` route)
- Test: `src/routes/intel-system-vision.test.js`

**Interfaces:**
- Consumes: `classifySystemVision` from Task 1; `systemsRepo.getSystemCoords(id)`; `friendlyAllianceTags()`; `parseSystemIdParam(req, res)`.
- Produces:
  - `playersRepo.getSystemVisionCandidates()`: the `players` rows Task 1 lists. `est_origin_*` is the home system (`home_system_id`) when it has coordinates, otherwise the system of the largest planet (`ORDER BY population DESC, planet_index ASC`). `own_biology` is `json_extract(levels_json, '$.Biology')` guarded by `json_valid`, `own_biology_at` is `observed_at`, both from `science_research`. Rows with `resigned_at` set or `joined = 'N/A'` are excluded.
  - `playersRepo.getSystemVisionHoldings()`: distinct `{ player_id, id, name, x, y }` for every owned planet whose system has coordinates.
  - `GET /hub-api/intel/system-vision/:systemId`, `requireAuth`. Answers `{ success: true, known: false }` when the system is unknown or has no coordinates, otherwise `{ success: true, known: true, system: { id, name }, confirmed, possible, friendly, unplaced }`. An invalid id answers 400 through `parseSystemIdParam`.

- [ ] **Step 1: Write the failing route test**, following `src/routes/intel-bio-threats.test.js` (temp DB through `AWT_DB_PATH`, a fake session, `http.get`). Seed: own alliance `SYNT` with one member row in `alliance_member_stats`, one foreign alliance, a target system at `(0, 0)`, and players that land in each list. Assert:
  - 200 and `known: true` with one name in each of `confirmed`, `possible`, `friendly`;
  - a foreign player with `resigned_at` set and one with `joined = 'N/A'` appear nowhere;
  - a foreign player with no `origin_system` but `home_system_id` 3 squares away and `biology: 5` with intel is in `confirmed` with note `'origin-estimated'`;
  - a member whose `science_research.levels_json` is `'{not json'` does not break the route: status 200;
  - a system id that is not in `systems` answers `known: false`; a system with `x` null answers `known: false`;
  - `/hub-api/intel/system-vision/abc` answers 400.

- [ ] **Step 2: Run it.** `node src/routes/intel-system-vision.test.js` fails on the 404 from the missing route.

- [ ] **Step 3: Add the two prepared statements and functions to `players.js`.**

- [ ] **Step 4: Add the route to `intel.js`.**

- [ ] **Step 5: Run it.** The route test ends with no `NOT OK` line and exit code 0.

- [ ] **Step 6: Commit** the three files.

### Task 3: The panel's HTML

**Files:**
- Create: `public/js/utils/system-vision-panel.js`
- Test: `src/utils/system-vision-panel.test.js`

**Interfaces:**
- Consumes: the route's response shape from Task 2.
- Produces: global `AWSystemVisionPanel` with
  - `buildSystemVisionHtml(data, { formatIntelAge } = {})` returning an HTML string;
  - `describeNote(row)` returning the row's note text;
  - `esc(value)`.
  - Markup hooks the wiring relies on: each of the three sections has `data-aw-svision-toggle`, `data-aw-svision-body` (starts `display:none`) and `data-aw-svision-chevron`, and carries `data-aw-svision-kind="confirmed" | "possible" | "friendly"`.

Exact copy:

| Where | Text |
|---|---|
| Headline | `Vision on this system: {c} confirmed · {p} possible · {f} friendly` |
| Section titles | `Sees this system ({n})` · `May see this system ({n})` · `Friendly vision ({n})` |
| Column heads | `Player`, `Alliance`, `Bio`, `Needs`, `Intel from`, `Note` |
| Empty section body | `Nobody.` |
| Footer, only when `unplaced > 0` | `{n} player(s) could not be judged: no origin or no science data on record.` |
| `whole-map` | `sees the whole map` |
| `may-whole-map` | `may see the whole map (biology never scanned)` |
| `origin-estimated` | `origin estimated` |
| `nearest-holding` | `if their origin is {system name} [{system id}]` |
| `intel-outdated` | `intel outdated (recorded bio {recordedBio})` |
| `never-scanned` | `biology never scanned` |
| `by-science` | `estimated from science level` |

`Bio` shows `≤ {bio}` when `ceiling` is true, else `{bio}`. `Needs` shows `whole map` when `wholeMap` is true, `—` when `needed` is null, else the number. The player name links to `/Game/Players/Profile/{player_id}`. Border colours: `#a33` red, `#a80` yellow, `#3a7` green; the rest follows `system-plan-panel.js`.

- [ ] **Step 1: Write the failing test**, in the shape of `src/utils/system-plan-panel.test.js`. Assert: the headline counts; each section title with its count; all three bodies start collapsed; an empty list renders `Nobody.`; a name `<b>Bad&"` appears escaped and never raw; `≤ 12` for a ceiling row and `12` for a confirmed one; `whole map` in the Needs cell; every note string above; the footer is absent at `unplaced: 0`, says `1 player could` at 1 and `2 players could` at 2; `formatIntelAge` output is used.

- [ ] **Step 2: Run it.** Fails with "Cannot find module".

- [ ] **Step 3: Implement the module** with the UMD wrapper from `system-plan-panel.js`.

- [ ] **Step 4: Run it.** Ends with `0 failed`.

- [ ] **Step 5: Commit** both files.

### Task 4: Wiring on the game page

**Files:**
- Modify: `public/js/core/page-injections.js` (side-effect import next to `system-plan-panel.js`; `export async function initSystemVision()` after `initSystemPlan`)
- Modify: `public/js/core/spy.js` (import the name; one gated line under the `initSystemPlan` line)
- Modify: `public/js/utils/hub-settings.js` (one entry after `systemPlan`)
- Modify: `src/utils/hub-settings.test.js` (one `GATES` entry: `'inject.systemVision': 'initSystemVision'`)
- Modify: `scripts/seed-dev-galaxy.js` (statements after the planet loop, inside the same transaction, that do not call `rnd()`)

**Interfaces:**
- Consumes: `AWSystemVisionPanel.buildSystemVisionHtml`, the route from Task 2, `systemPlanTimersRow()`, `formatSqliteUtc`.
- Produces: `initSystemVision()`; settings key `inject.systemVision`, group `systems`, label `Who sees this system`, description `Three tables under a system page: confirmed, possible and friendly vision.`

- [ ] **Step 1: Add the `GATES` entry to `hub-settings.test.js` and run `node src/utils/hub-settings.test.js`.** It fails on "the gate table covers exactly the catalogue's injections".

- [ ] **Step 2: Add the `INJECTIONS` entry and the gated call in `spy.js`:**
  `if (enabled('inject.systemVision')) initSystemVision().catch(err => console.error('[Spy] system vision failed:', err.message));`

- [ ] **Step 3: Implement `initSystemVision()`.** Same system-id match as `initSystemPlan`. Skip when `#aw-system-vision` already carries this id in `data-key`. Fetch `/hub-api/intel/system-vision/{id}`; on failure or `known: false` remove any old panel and return. Build a `div.row#aw-system-vision`, set `data-key`, wire each `data-aw-svision-toggle` to show or hide its own body and flip its chevron. Insert after `#aw-system-plan` or `#aw-system-plan-add` when one exists, otherwise after `systemPlanTimersRow()`. A stale panel for another system id is removed before the new one is inserted.

- [ ] **Step 4: Run `node src/utils/hub-settings.test.js`.** Ends with `0 failed`.

- [ ] **Step 5: Extend the seed.** Give three `SynthRival` rows current intel (`has_intel = 1`, `intel_updated_at` at a fixed time, because the seed is deterministic, all six sciences set, one of them `biology = 26`), set one other rival to `science_level = 26`, and raise two `SynthMember` rows to `biology = 6` so green is populated on most systems.

- [ ] **Step 6: Check in the browser.** `node scripts/seed-dev-galaxy.js --force` against a scratch database (`AWT_DB_PATH`), `COOKIE_SECURE=false npm run dev`, open a system page: three tables, collapsed, counts match the headline, each expands; the panel sits below the system-plan block; switching the extra off in Settings removes it. Where the proxied game page cannot be opened locally, fetch the route for three system ids and render `buildSystemVisionHtml` in a scratch page instead, and say so in the pull request.

- [ ] **Step 7: Commit** the five files.

### Task 5: Proof and pull request

- [ ] **Step 1: `npm test`.** Every suite passes.
- [ ] **Step 2: Confirm the diff.** `git diff --name-only origin/main...HEAD` lists only the files named in this plan and the two documents.
- [ ] **Step 3: Push the branch and open the pull request** against `trasher-is/awt` `main`. The body says why, lists what is unverified, and ends with the attribution line. No merge.
