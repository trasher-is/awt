const db = require('../database');
const { time: identityTime } = require('../utils/battle-context');

const identityStmt = db.prepare('SELECT joined,battle_race_not_before FROM players WHERE id=?');
// Only the game's explicit Joined signal changes the identity. A heuristic reset
// continues to preserve every historical intel value (issues #46/#48).
function joinedTransition(id, incoming, now = Date.now()) {
    const before = identityStmt.get(id);
    const old = before?.joined ?? null, prior = identityTime(old), next = identityTime(incoming);
    const cutoff = identityTime(before?.battle_race_not_before);
    if (incoming === 'N/A') {
        return { joined: 'N/A', confirmed: prior !== null,
            cutoff: prior !== null ? new Date(Math.max(now, cutoff ?? -Infinity)).toISOString().slice(0, 19).replace('T', ' ') : before?.battle_race_not_before ?? null };
    }
    if (next === null || next > now || (prior !== null && next < prior)
        || (old === 'N/A' && cutoff !== null && next < Math.floor(cutoff / 86400000) * 86400000)) {
        return { joined: old, confirmed: false, cutoff: before?.battle_race_not_before ?? null };
    }
    const confirmed = prior !== null ? next > prior : old === 'N/A';
    return { joined: prior === next ? old : incoming, confirmed,
        cutoff: confirmed ? new Date(Math.max(next, cutoff ?? -Infinity)).toISOString() : before?.battle_race_not_before ?? null };
}
const invalidateIdentityStmt = db.prepare(`UPDATE players SET has_intel=0,
    battle_race_inference=NULL,battle_race_not_before=? WHERE id=?`);
function applyJoinedTransition(id, incoming) {
    const transition = joinedTransition(id, incoming);
    if (transition.confirmed) invalidateIdentityStmt.run(transition.cutoff, id);
    return transition.joined;
}

// --- players: read (intel.js) ---

// last_activity_at (2026-09-04): a real timestamp from the API's Player/{id} detail sweep
// (player-api-sync.js's background staleness sweep — runs for essentially every player,
// automatically), vs. idle_time, a duration STRING frozen at whatever moment a full profile
// scrape last happened (DOM-scrape only, ~half the roster ever gets one). Confirmed against
// production: last_activity_at covers 138/139 players, idle_time only 72/139 — and unlike
// idle_time, a timestamp can be turned into an ALWAYS-CURRENT "idle for Xh Ym" at render
// time, rather than staying frozen at whatever it read when scraped. The client prefers
// last_activity_at when present, falling back to idle_time only when it's null.
//
// Every column the War Room can show (issue #113) is selected here; the panel decides what
// is visible. Public-profile fields (level, points, ranking, joined, battles...) are shown
// as-is; deep-scan fields stay behind has_intel / stats_scraped_at on the client, so a
// never-scanned player reads "?" rather than a zero dressed up as a fact.
const getWarRoomPlayersStmt = db.prepare(`
    SELECT p.id, p.name, p.economy, p.social, p.physics, p.mathematics, p.energy, p.biology, p.idle_time,
           p.last_activity_at,
           p.race_attack, p.race_defense, p.race_speed, p.race_production, p.race_science,
           p.race_growth, p.race_culture, p.race_trader, p.race_sul,
           p.updated_at as player_scan_time, p.intel_updated_at, p.stats_scraped_at,
           p.total_population, p.total_factories, p.total_farms, p.total_cybernetics, p.total_labs,
           p.trade_revenue, p.artefact,
           p.level, p.culture_level, p.science_level, p.points, p.ranking, p.has_intel,
           p.cv_used, p.cv_limit,
           p.science_rate, p.culture_rate, p.production_rate, p.astro_dollars, p.production_points,
           p.eco_bonus, p.number_of_battles, p.battle_luckiness, p.country, p.joined, p.logins, p.last_login_at,
           a.tag as alliance_tag,
           (SELECT COUNT(*) FROM planets WHERE owner_id = p.id) as total_planets,
           -- Battles counted from the reports the hub holds, NOT p.number_of_battles: that is
           -- the game API's numberOfBattles, which reads 0-3 for everyone (2026-10-05: a player
           -- with 29 stored reports had 0). Two index-backed counts; a self-battle counts once.
           (SELECT COUNT(*) FROM battle_reports WHERE att_player_id = p.id)
             + (SELECT COUNT(*) FROM battle_reports WHERE def_player_id = p.id AND att_player_id IS NOT p.id) as battle_count,
           -- Luck: the TOTAL of this player's side of each stored report's luckiness ("Combat
           -- Variance", +(1-w)^2 for the winner, the same negative for the loser), not
           -- p.battle_luckiness, which is the game's figure over its own 0-3 battle count. A
           -- total, because only ~3% of battles carry any luck: an average over 30 battles
           -- rounds to 0.00 for almost everyone. NULL (shown "-") when there are no reports.
           (SELECT ROUND(SUM(l), 2) FROM (
               SELECT att_luckiness AS l FROM battle_reports WHERE att_player_id = p.id
               UNION ALL SELECT def_luckiness FROM battle_reports WHERE def_player_id = p.id AND att_player_id IS NOT p.id)) as battle_luck,
           -- Live population sum for the calculated Max CV (see max-combat-value.js). The
           -- War Room is scoped to an enemy alliance, which is the only place the figure is
           -- actually wanted: the game never prints an enemy's CV limit anywhere.
           (SELECT COALESCE(SUM(population), 0) FROM planets WHERE owner_id = p.id) as owned_population
    FROM players p
    JOIN alliances a ON p.alliance_id = a.id
    WHERE p.alliance_id = ?
`);
function getWarRoomPlayers(allianceId) {
    return getWarRoomPlayersStmt.all(allianceId);
}

const getAllianceIntelPlayerIdsStmt = db.prepare(`
    SELECT id FROM players
    WHERE alliance_id = ? AND has_intel = 1
`);
function getAllianceIntelPlayerIds(allianceId) {
    return getAllianceIntelPlayerIdsStmt.all(allianceId);
}

const countPlayersStmt = db.prepare(`SELECT COUNT(*) as count FROM players`);
function countPlayers() {
    return countPlayersStmt.get().count;
}

const listPlayerIdsStmt = db.prepare(`SELECT id FROM players ORDER BY id ASC`);
// For the sidebar's game links (GET /intel/link-index): every current name and its id.
const listPlayerNameIdsStmt = db.prepare(`SELECT id, name FROM players WHERE name IS NOT NULL AND name != ''`);
function listPlayerNameIds() {
    return listPlayerNameIdsStmt.all();
}
function listPlayerIds() {
    return listPlayerIdsStmt.all();
}

// owned_population is the LIVE sum from system scans, deliberately not players.total_population
// (the Statistics page's own figure, which the game itself publishes ~4 days behind — see
// buildBuildingsCard). It feeds the calculated Max CV, where using a four-day-old population
// would quietly understate a ceiling people are deciding whether to attack into.
const getFullPlayersDbStmt = db.prepare(`
    SELECT p.*, a.tag as alliance_tag,
           (SELECT COUNT(*) FROM planets WHERE owner_id = p.id) as planet_count,
           (SELECT COALESCE(SUM(population), 0) FROM planets WHERE owner_id = p.id) as owned_population,
           -- Same battle count and luck as getWarRoomPlayers (not the game's fields; see there).
           (SELECT COUNT(*) FROM battle_reports WHERE att_player_id = p.id)
             + (SELECT COUNT(*) FROM battle_reports WHERE def_player_id = p.id AND att_player_id IS NOT p.id) as battle_count,
           (SELECT ROUND(SUM(l), 2) FROM (
               SELECT att_luckiness AS l FROM battle_reports WHERE att_player_id = p.id
               UNION ALL SELECT def_luckiness FROM battle_reports WHERE def_player_id = p.id AND att_player_id IS NOT p.id)) as battle_luck
    FROM players p
    LEFT JOIN alliances a ON p.alliance_id = a.id
`);
function getFullPlayersDb() {
    return getFullPlayersDbStmt.all();
}

// Lightweight id->joined map for the Ranking/EcoBonus page injection (issue: "add joined-date
// to every player in the Eco Bonus ranking page"). Excludes 'N/A' the same way
// getPendingNewPlayerAnnouncements does, since that sentinel means "resigned, no real date".
const getJoinedDatesStmt = db.prepare(`
    SELECT id, joined FROM players WHERE joined IS NOT NULL AND joined != 'N/A'
`);
function getJoinedDates() {
    return getJoinedDatesStmt.all();
}

// Arity varies per call (memberIds length), so prepared fresh each call — same reasoning as
// systems.js's getSystemsByIds.
function getAllianceTagForMembers(memberIds) {
    if (!memberIds.length) return undefined;
    const marks = memberIds.map(() => '?').join(',');
    return db.prepare(`
        SELECT a.tag, COUNT(*) AS n
        FROM players p JOIN alliances a ON p.alliance_id = a.id
        WHERE p.id IN (${marks})
        GROUP BY a.tag ORDER BY n DESC LIMIT 1
    `).get(...memberIds);
}

function getVisionObservers(memberIds) {
    if (!memberIds.length) return [];
    const marks = memberIds.map(() => '?').join(',');
    return db.prepare(`
        SELECT p.id AS playerId, p.name, p.biology, p.science_level,
               s.id AS originSystemId, s.x, s.y
        FROM players p
        JOIN systems s ON p.origin_system = s.id
        WHERE p.id IN (${marks})
          AND p.origin_system IS NOT NULL AND p.origin_system > 0
          AND s.x IS NOT NULL AND s.y IS NOT NULL
    `).all(...memberIds);
}

const getPlayerWithPlanetCountStmt = db.prepare(`
    SELECT p.*,
           a.tag as alliance_tag,
           (SELECT COUNT(*) FROM planets WHERE owner_id = ?) as planet_count
    FROM players p
    LEFT JOIN alliances a ON p.alliance_id = a.id
    WHERE p.id = ?
`);
function getPlayerWithPlanetCount(playerId) {
    return getPlayerWithPlanetCountStmt.get(playerId, playerId);
}

// --- player_logins: read (intel.js) ---

const getPlayerLoginHistoryStmt = db.prepare(`
    SELECT timestamp, total_logins
    FROM player_logins
    WHERE player_id = ?
    ORDER BY timestamp ASC
    LIMIT 30
`);
function getPlayerLoginHistory(playerId) {
    return getPlayerLoginHistoryStmt.all(playerId);
}

const getPlayerLoginHeatmapStmt = db.prepare(`
    SELECT strftime('%H', timestamp) as hour, COUNT(*) as count
    FROM player_logins
    WHERE player_id = ?
    GROUP BY hour
`);
function getPlayerLoginHeatmap(playerId) {
    return getPlayerLoginHeatmapStmt.all(playerId);
}

// --- players / player_logins: write (sync.js) ---

// System-scan upsert: preserves existing alliance_id when the new value is null.
const upsertPlayerBasicStmt = db.prepare(`
    INSERT INTO players (id, name, alliance_id) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        alliance_id = CASE WHEN excluded.alliance_id IS NOT NULL THEN excluded.alliance_id ELSE players.alliance_id END,
        updated_at = CURRENT_TIMESTAMP
`);
function upsertPlayerBasic(id, name, allianceId) {
    upsertPlayerBasicStmt.run(id, name, allianceId);
}

const getPlayerNameWithTagStmt = db.prepare(`
    SELECT p.name, a.tag AS alliance_tag
    FROM players p
    LEFT JOIN alliances a ON p.alliance_id = a.id
    WHERE p.id = ?
`);
function getPlayerNameWithTag(id) {
    return getPlayerNameWithTagStmt.get(id);
}

// --- alliance-wide intel visibility (Various Changes, 2026-09-13) ---
// Read BEFORE upsertPlayerFull, which latches has_intel to 1 and would erase the very
// distinction between "first ever" and "regained". See /sync/player-detail.
const getIntelVisibilityStmt = db.prepare(`
    SELECT has_intel, intel_visible, intel_seen_raw,
           intel_lost_announced_at, intel_regained_announced_at
    FROM players WHERE id = ?
`);
function getIntelVisibility(id) {
    return getIntelVisibilityStmt.get(id) || null;
}

// Kept out of upsertPlayerFull deliberately: that statement's whole design is the has_intel
// CASE guard, which exists so a sightless sync can never erase hard-won values. These
// columns need the exact opposite — they must record the zeros, because a zero IS the
// observation being tracked.
const setIntelVisibilityStmt = db.prepare(`
    UPDATE players SET intel_visible = @intel_visible, intel_seen_raw = @intel_seen_raw
    WHERE id = @id
`);
function setIntelVisibility(id, { intelVisible, intelSeenRaw }) {
    setIntelVisibilityStmt.run({ id, intel_visible: intelVisible, intel_seen_raw: intelSeenRaw });
}

const markIntelLostAnnouncedStmt = db.prepare(`UPDATE players SET intel_lost_announced_at = CURRENT_TIMESTAMP WHERE id = ?`);
const markIntelRegainedAnnouncedStmt = db.prepare(`UPDATE players SET intel_regained_announced_at = CURRENT_TIMESTAMP WHERE id = ?`);
function markIntelAnnounced(id, direction) {
    if (direction === 'lost') markIntelLostAnnouncedStmt.run(id);
    else if (direction === 'regained') markIntelRegainedAnnouncedStmt.run(id);
}

// Various Changes: resigned/returned enemy (2026-09-12) — the roster sync reads this
// BEFORE upsertPlayerFromApiList overwrites `joined`, so it can compare old vs new and
// catch the 'N/A' transition either direction. name is included for the alert wording.
const getPlayerJoinedWithTagStmt = db.prepare(`
    SELECT p.name, p.joined, a.tag AS alliance_tag
    FROM players p
    LEFT JOIN alliances a ON p.alliance_id = a.id
    WHERE p.id = ?
`);
function getPlayerJoinedWithTag(id) {
    return getPlayerJoinedWithTagStmt.get(id);
}

// Also carries the stored home, and whether the hub still records that planet as this
// player's — see keepStoredHome in routes/sync.js.
const getPlayerRestartCheckStmt = db.prepare(`
    SELECT p.logins, p.points, p.origin_system,
           p.home_planet_id, p.home_system_id, p.home_planet_index, p.possible_homes,
           EXISTS (SELECT 1 FROM planets h
                   WHERE h.system_id = p.home_system_id AND h.planet_index = p.home_planet_index
                     AND h.owner_id = p.id) AS home_still_theirs
    FROM players p WHERE p.id = ?
`);
function getPlayerRestartCheck(id) {
    return getPlayerRestartCheckStmt.get(id);
}

// Existence check only — used by /sync/news (sync.js) to guard other_player_id before it
// is stored or used for crediting: a News row can name a player the hub has never scanned
// (no players row exists yet), and news_events.other_player_id has a FOREIGN KEY to
// players(id) that would otherwise abort the insert.
const playerExistsByIdStmt = db.prepare(`SELECT 1 FROM players WHERE id = ?`);
function playerExistsById(id) {
    return playerExistsByIdStmt.get(id) !== undefined;
}

// The reset is a HEURISTIC and heuristics misfire (see issues #46/#48: a false
// restart once zeroed a player's race picks). So it may only clear columns the
// upsert below writes UNCONDITIONALLY — the public stats anyone can read off the
// profile/ranking. It must NOT touch the intel-derived columns (sciences per
// field, race picks, artefact, eco bonus, has_intel), because those are governed
// solely by the `has_intel` CASE guard in the upsert: hard-won intel must never
// be destroyed by a guess. A genuinely restarted player keeps stale intel (with
// its old intel_updated_at) until the next scan with vision overwrites it —
// cosmetic staleness beats irreversible data loss. A restart supported by a login-counter
// reset must discard the old origin when the new origin is not yet available; ordinary
// partial scans preserve it in sync.js instead of clearing it on a differing origin alone.
const resetPlayerOnRestartStmt = db.prepare(`
    UPDATE players SET
        level=0, points=0, ranking=NULL, science_level=0, culture_level=0,
        origin_system=NULL,
        home_planet_id=NULL, home_system_id=NULL, home_planet_index=NULL, possible_homes='[]',
        total_planets=0, total_population=0, total_farms=0, total_factories=0, total_labs=0, total_cybernetics=0, cv_used=0, cv_limit=0,
        stats_scraped_at=NULL,
        battle_race_inference=NULL, battle_race_not_before=CURRENT_TIMESTAMP
    WHERE id = ?
`);
function resetPlayerOnRestart(id) {
    resetPlayerOnRestartStmt.run(id);
}

const upsertPlayerFullStmt = db.prepare(`
    INSERT INTO players (
        id, name, alliance_id, country, local_time, idle_time, last_activity_at, origin_system,
        level, ranking, points, science_level, culture_level,
        biology, economy, energy, mathematics, physics, social,
        trade_revenue, artefact, eco_bonus,
        race_growth, race_science, race_culture, race_production, race_speed, race_attack, race_defense,
        race_trader, race_sul, joined, logins, has_intel, intel_updated_at,
        home_planet_id, home_system_id, home_planet_index, possible_homes,
        total_planets, total_population, total_farms, total_factories, total_labs, total_cybernetics, cv_used, cv_limit,
        max_farms, max_factories, max_labs, max_cybernetics,
        stats_scraped_at
    ) VALUES (
        @id, @name, @alliance_id, @country, @local_time, @idle_time, @last_activity_at, @origin_system,
        @level, @ranking, @points, @science_level, @culture_level,
        @biology, @economy, @energy, @mathematics, @physics, @social,
        @trade_revenue, @artefact, @eco_bonus,
        @race_growth, @race_science, @race_culture, @race_production, @race_speed, @race_attack, @race_defense,
        @race_trader, @race_sul, @joined, @logins, @has_intel,
        CASE WHEN @has_intel = 1 THEN CURRENT_TIMESTAMP ELSE NULL END,
        @home_planet_id, @home_system_id, @home_planet_index, @possible_homes,
        @total_planets, @total_population, @total_farms, @total_factories, @total_labs, @total_cybernetics, @cv_used, @cv_limit,
        @max_farms, @max_factories, @max_labs, @max_cybernetics,
        CURRENT_TIMESTAMP
    ) ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, alliance_id=excluded.alliance_id, country=excluded.country,
        local_time=excluded.local_time, idle_time=excluded.idle_time, origin_system=excluded.origin_system,
        -- last_activity_at is also written by the API sweep (a real timestamp straight from
        -- the game) — a DOM scrape's derived guess must never clobber a fresher API reading
        -- just because it happened to sync later, so this only advances the value, never
        -- regresses it. datetime() normalizes both sides (offsets included) before comparing.
        last_activity_at = CASE
            WHEN excluded.last_activity_at IS NOT NULL
                 AND (players.last_activity_at IS NULL OR datetime(excluded.last_activity_at) > datetime(players.last_activity_at))
            THEN excluded.last_activity_at
            ELSE players.last_activity_at
        END,
        level=excluded.level, ranking=excluded.ranking, points=excluded.points,
        science_level=excluded.science_level, culture_level=excluded.culture_level,
        joined=excluded.joined, logins=excluded.logins,
        home_planet_id=excluded.home_planet_id, home_system_id=excluded.home_system_id, home_planet_index=excluded.home_planet_index,
        possible_homes=excluded.possible_homes, total_planets=excluded.total_planets, total_population=excluded.total_population,
        total_farms=excluded.total_farms, total_factories=excluded.total_factories, total_labs=excluded.total_labs,
        total_cybernetics=excluded.total_cybernetics, cv_used=excluded.cv_used, cv_limit=excluded.cv_limit,
        max_farms=excluded.max_farms, max_factories=excluded.max_factories, max_labs=excluded.max_labs, max_cybernetics=excluded.max_cybernetics,
        stats_scraped_at=CURRENT_TIMESTAMP,
        updated_at=CURRENT_TIMESTAMP,

        biology = CASE WHEN excluded.has_intel = 1 THEN excluded.biology ELSE players.biology END,
        economy = CASE WHEN excluded.has_intel = 1 THEN excluded.economy ELSE players.economy END,
        energy = CASE WHEN excluded.has_intel = 1 THEN excluded.energy ELSE players.energy END,
        mathematics = CASE WHEN excluded.has_intel = 1 THEN excluded.mathematics ELSE players.mathematics END,
        physics = CASE WHEN excluded.has_intel = 1 THEN excluded.physics ELSE players.physics END,
        social = CASE WHEN excluded.has_intel = 1 THEN excluded.social ELSE players.social END,
        trade_revenue = CASE WHEN excluded.has_intel = 1 THEN excluded.trade_revenue ELSE players.trade_revenue END,
        artefact = CASE WHEN excluded.has_intel = 1 THEN excluded.artefact ELSE players.artefact END,
        eco_bonus = CASE WHEN excluded.has_intel = 1 THEN excluded.eco_bonus ELSE players.eco_bonus END,
        race_growth = CASE WHEN excluded.has_intel = 1 THEN excluded.race_growth ELSE players.race_growth END,
        race_science = CASE WHEN excluded.has_intel = 1 THEN excluded.race_science ELSE players.race_science END,
        race_culture = CASE WHEN excluded.has_intel = 1 THEN excluded.race_culture ELSE players.race_culture END,
        race_production = CASE WHEN excluded.has_intel = 1 THEN excluded.race_production ELSE players.race_production END,
        race_speed = CASE WHEN excluded.has_intel = 1 THEN excluded.race_speed ELSE players.race_speed END,
        race_attack = CASE WHEN excluded.has_intel = 1 THEN excluded.race_attack ELSE players.race_attack END,
        race_defense = CASE WHEN excluded.has_intel = 1 THEN excluded.race_defense ELSE players.race_defense END,
        race_trader = CASE WHEN excluded.has_intel = 1 THEN excluded.race_trader ELSE players.race_trader END,
        race_sul = CASE WHEN excluded.has_intel = 1 THEN excluded.race_sul ELSE players.race_sul END,
        intel_updated_at = CASE WHEN excluded.has_intel = 1 THEN CURRENT_TIMESTAMP ELSE players.intel_updated_at END,
        has_intel = CASE WHEN excluded.has_intel = 1 THEN 1 ELSE players.has_intel END
`);
function upsertPlayerFull(player) {
    db.transaction(() => {
        const joined = applyJoinedTransition(player.id, player.joined);
        upsertPlayerFullStmt.run({ ...player, joined, has_intel: joined === 'N/A' ? 0 : player.has_intel });
    })();
}

const insertPlayerLoginStmt = db.prepare(`INSERT INTO player_logins (player_id, total_logins) VALUES (?, ?)`);
function insertPlayerLogin(playerId, totalLogins) {
    insertPlayerLoginStmt.run(playerId, totalLogins);
}

// --- player_login_samples: every observation of the counter (sync.js writes, intel.js reads) ---
// Unlike player_logins, a row lands here on EVERY scan that carried the counter, changed or
// not — "unchanged at time T" is the fact the profile's quiet-window analysis (issue #137)
// needs and nothing else records. See database.js for the table's rationale.
const insertLoginSampleStmt = db.prepare(`INSERT INTO player_login_samples (player_id, total_logins) VALUES (?, ?)`);
const pruneLoginSamplesStmt = db.prepare(`DELETE FROM player_login_samples WHERE player_id = ? AND observed_at < datetime('now', ?)`);
function recordLoginSample(playerId, totalLogins, keepDays = 30) {
    insertLoginSampleStmt.run(playerId, totalLogins);
    pruneLoginSamplesStmt.run(playerId, `-${Math.max(1, Math.floor(keepDays))} days`);
}

const getPlayerLoginSamplesStmt = db.prepare(`
    SELECT observed_at, total_logins
    FROM player_login_samples
    WHERE player_id = ? AND observed_at >= datetime('now', ?)
    ORDER BY observed_at ASC
`);
function getPlayerLoginSamples(playerId, days = 8) {
    return getPlayerLoginSamplesStmt.all(playerId, `-${Math.max(1, Math.floor(days))} days`);
}

// Alliance-scan member upsert: unconditionally overwrites alliance_id (unlike
// upsertPlayerBasic above, which preserves it when the new value is null). Two distinct
// call shapes in the original code — kept separate per the no-behavior-change rule.
const upsertAllianceMemberBasicStmt = db.prepare(`
    INSERT INTO players (id, name, alliance_id) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
        name=excluded.name,
        alliance_id=excluded.alliance_id,
        updated_at=CURRENT_TIMESTAMP
`);
function upsertAllianceMemberBasic(id, name, allianceId) {
    upsertAllianceMemberBasicStmt.run(id, name, allianceId);
}

const upsertPlayerNameOnlyStmt = db.prepare(`
    INSERT INTO players (id, name, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, updated_at=CURRENT_TIMESTAMP
`);
function upsertPlayerNameOnly(id, name) {
    upsertPlayerNameOnlyStmt.run(id, name);
}

// --- players: read (discord_bot.js) ---

// The caller's own origin rides along: a bio advantage only threatens you if the holder can
// actually SEE you, and the game measures that from origin to origin (see vision-model.js).
const getPlayerBiologyByNameStmt = db.prepare(`
    SELECT p.id, p.biology, p.alliance_id, p.origin_system, s.x AS origin_x, s.y AS origin_y
    FROM players p
    LEFT JOIN systems s ON s.id = p.origin_system
    WHERE LOWER(p.name) = ?
`);
function getPlayerBiologyByName(name) {
    return getPlayerBiologyByNameStmt.get(name);
}

// Shared "significant bio advantage" margins for both !bio (discord_bot.js) and the Science
// page's threat pills (routes/intel.js) — kept here so the two can't quietly drift apart.
//
// Split in two (2026-09-13) because the red and yellow pills are answering different
// questions and deserve different bars. Red is CONFIRMED biology, read from a real
// intelligence report, so it can afford to wait for a decisive +6 gap. Yellow is a player
// we have never scanned, where all we have is science level — the ceiling biology could be
// at — so it is a suspicion rather than a finding, and a +4 bar gives useful warning while
// the gap is still closable. Was a single margin of 5 serving both.
const BIO_THREAT_MARGIN_CONFIRMED = 6;
const BIO_THREAT_MARGIN_SUSPECTED = 4;

// ORIGIN, and a fallback for when the game will not tell us. A player's vision is measured
// from the system they started in, so the threat question is "can they reach you from
// there" — but the game only reveals an origin for a system WE have vision of, which is
// precisely not the distant, high-biology players who matter most. The fallback is their
// biggest planet: measured against every player whose real origin the game did give us, it
// picked the right system 34 times out of 34. It retires itself as biology grows and the
// real origins arrive.
const THREAT_ORIGIN_COLUMNS = `
           p.origin_system,
           os.x AS origin_x, os.y AS origin_y,
           es.id AS est_origin_system, es.x AS est_origin_x, es.y AS est_origin_y`;
const THREAT_ORIGIN_JOINS = `
    LEFT JOIN systems os ON os.id = p.origin_system
    LEFT JOIN systems es ON es.id = (
        SELECT pl.system_id FROM planets pl
        WHERE pl.owner_id = p.id
        ORDER BY pl.population DESC, pl.planet_index ASC
        LIMIT 1
    )`;

// Your own alliance is excluded from both queries (2026-09-15). A mate with more biology
// than you is not a threat to you — they cannot attack you — so listing them only crowds
// out the players who are, which matters here because the LIMIT below is what the pill
// counts and the modal shows. Done in SQL rather than by filtering the results for exactly
// that reason: dropping them afterwards would spend the 25 rows on people the reader is
// about to ignore. @allyId is null for a viewer with no alliance, which excludes nobody;
// IFNULL guards the unaffiliated, who must never be swept out by a null-vs-null comparison.
const THREAT_EXCLUDE_OWN_ALLIANCE = `AND (@allyId IS NULL OR IFNULL(p.alliance_id, -1) != @allyId)`;

const getThreatPlayersByBiologyStmt = db.prepare(`
    SELECT p.id as player_id, p.name, p.biology, p.science_level, a.tag as ally_tag,
           p.has_intel,
           ${THREAT_ORIGIN_COLUMNS}
    FROM players p
    LEFT JOIN alliances a ON p.alliance_id = a.id
    ${THREAT_ORIGIN_JOINS}
    WHERE p.has_intel = 1 AND p.biology >= @threshold AND p.id != @excludeId
    ${THREAT_EXCLUDE_OWN_ALLIANCE}
    ORDER BY p.biology DESC, p.name ASC
    LIMIT 25
`);
function getThreatPlayersByBiology(threshold, excludeId, excludeAllianceId = null) {
    return getThreatPlayersByBiologyStmt.all({
        threshold, excludeId, allyId: Number.isInteger(excludeAllianceId) ? excludeAllianceId : null,
    });
}

const getThreatPlayersByScienceStmt = db.prepare(`
    SELECT p.id as player_id, p.name, p.biology, p.science_level, a.tag as ally_tag,
           p.has_intel,
           ${THREAT_ORIGIN_COLUMNS}
    FROM players p
    LEFT JOIN alliances a ON p.alliance_id = a.id
    ${THREAT_ORIGIN_JOINS}
    WHERE p.has_intel = 0 AND p.science_level >= @threshold AND p.id != @excludeId
    ${THREAT_EXCLUDE_OWN_ALLIANCE}
    ORDER BY p.science_level DESC, p.name ASC
    LIMIT 25
`);
function getThreatPlayersByScience(threshold, excludeId, excludeAllianceId = null) {
    return getThreatPlayersByScienceStmt.all({
        threshold, excludeId, allyId: Number.isInteger(excludeAllianceId) ? excludeAllianceId : null,
    });
}

// True counts, unbounded by the LIST queries' LIMIT 25 — issue #153's pill needs the real
// number even when the list itself is capped for display.
const countThreatPlayersByBiologyStmt = db.prepare(`
    SELECT COUNT(*) as count FROM players WHERE has_intel = 1 AND biology >= ? AND id != ?
`);
function countThreatPlayersByBiology(threshold, excludeId) {
    return countThreatPlayersByBiologyStmt.get(threshold, excludeId).count;
}

const countThreatPlayersByScienceStmt = db.prepare(`
    SELECT COUNT(*) as count FROM players WHERE has_intel = 0 AND science_level >= ? AND id != ?
`);
function countThreatPlayersByScience(threshold, excludeId) {
    return countThreatPlayersByScienceStmt.get(threshold, excludeId).count;
}

// SYSTEM VISION — everyone who could see ONE system (the system page's three tables; the
// sorting is src/utils/system-vision.js). The threat queries above cannot serve it: they are
// capped at 25 rows, thresholded against the viewer's own biology, and leave the viewer's
// alliance out, and this needs the whole roster, friendly players included.
//
// est_origin_* carries the LIKELY origin for a player the game never gave us one for: the
// home system a profile scrape recorded (the first planet on their profile) when there is
// one, otherwise the system of their largest planet, as THREAT_ORIGIN_JOINS has it. Same
// column names as the threat queries on purpose, so resolveThreatOrigin reads both.
//
// own_biology is a member's own Science page read. A member usually has no intel row of
// their own — nobody scans an ally — so without it their biology would only ever be
// guessed from the science level. json_valid guards the read: json_extract raises on
// malformed text, and one unreadable row must not fail the query for every system page.
//
// Resigned accounts are left out by both signals. resigned_at comes from the per-player API
// call, which stops answering for a resigned account, so joined = 'N/A' — the game's own
// marker — is the only one many of them carry. A resigned player sees nothing, and with a
// high science level would otherwise be listed on every system.
const getSystemVisionCandidatesStmt = db.prepare(`
    SELECT p.id AS player_id, p.name, a.tag AS ally_tag,
           p.biology, p.economy, p.energy, p.mathematics, p.physics, p.social, p.science_level,
           p.has_intel, p.intel_updated_at, p.joined, p.battle_race_not_before,
           p.origin_system, os.x AS origin_x, os.y AS origin_y,
           es.id AS est_origin_system, es.x AS est_origin_x, es.y AS est_origin_y,
           CASE WHEN json_valid(r.levels_json) THEN json_extract(r.levels_json, '$.Biology') END AS own_biology,
           r.observed_at AS own_biology_at
    FROM players p
    LEFT JOIN alliances a ON a.id = p.alliance_id
    LEFT JOIN systems os ON os.id = p.origin_system
    LEFT JOIN systems es ON es.id = COALESCE(
        (SELECT hs.id FROM systems hs
         WHERE hs.id = p.home_system_id AND hs.x IS NOT NULL AND hs.y IS NOT NULL),
        (SELECT pl.system_id FROM planets pl
         WHERE pl.owner_id = p.id
         ORDER BY pl.population DESC, pl.planet_index ASC
         LIMIT 1)
    )
    LEFT JOIN science_research r ON r.player_id = p.id
    WHERE p.resigned_at IS NULL AND IFNULL(p.joined, '') != 'N/A'
`);
function getSystemVisionCandidates() {
    return getSystemVisionCandidatesStmt.all();
}

// Every system each player holds a planet in — the "nearest holding" a foreign player's
// vision is measured from when the game never told us where they started.
const getSystemVisionHoldingsStmt = db.prepare(`
    SELECT DISTINCT pl.owner_id AS player_id, s.id, s.name, s.x, s.y
    FROM planets pl
    JOIN systems s ON s.id = pl.system_id
    WHERE pl.owner_id IS NOT NULL AND s.x IS NOT NULL AND s.y IS NOT NULL
`);
function getSystemVisionHoldings() {
    return getSystemVisionHoldingsStmt.all();
}

const getPlayerTravelStatsByNameStmt = db.prepare(`SELECT name, race_speed, energy FROM players WHERE name LIKE ?`);
function getPlayerTravelStatsByName(name) {
    return getPlayerTravelStatsByNameStmt.get(name);
}

const countUnaffiliatedIntelPlayersStmt = db.prepare(`
    SELECT COUNT(*) as count FROM players p
    WHERE p.alliance_id IS NULL
    AND p.has_intel = 1
`);
function countUnaffiliatedIntelPlayers() {
    return countUnaffiliatedIntelPlayersStmt.get().count;
}

const listUnaffiliatedIntelPlayersStmt = db.prepare(`
    SELECT id, name FROM players
    WHERE alliance_id IS NULL AND has_intel = 1
    ORDER BY name ASC
`);
function listUnaffiliatedIntelPlayers() {
    return listUnaffiliatedIntelPlayersStmt.all();
}

const listAllianceIntelPlayersStmt = db.prepare(`
    SELECT id, name FROM players
    WHERE alliance_id = ? AND has_intel = 1
    ORDER BY name ASC
`);
function listAllianceIntelPlayers(allianceId) {
    return listAllianceIntelPlayersStmt.all(allianceId);
}
// The FULL roster, intel or not (2026-09-13). !intels used to list only scanned members,
// which meant an alliance we have no intel on could not be opened at all — and the player
// card it leads to already degrades gracefully, showing "--" for anything unscanned. A
// directory that hides everything it does not fully know is not much of a directory.
const listAlliancePlayersStmt = db.prepare(`
    SELECT id, name, has_intel FROM players WHERE alliance_id = ? ORDER BY has_intel DESC, name COLLATE NOCASE
`);
function listAlliancePlayers(allianceId) {
    return listAlliancePlayersStmt.all(allianceId);
}

const listUnaffiliatedPlayersStmt = db.prepare(`
    SELECT id, name, has_intel FROM players WHERE alliance_id IS NULL ORDER BY has_intel DESC, name COLLATE NOCASE
`);
function listUnaffiliatedPlayers() {
    return listUnaffiliatedPlayersStmt.all();
}

const countUnaffiliatedPlayersStmt = db.prepare(`SELECT COUNT(*) as count FROM players WHERE alliance_id IS NULL`);
function countUnaffiliatedPlayers() {
    return countUnaffiliatedPlayersStmt.get().count;
}


const getPlayerFullByIdStmt = db.prepare(`
    SELECT p.*, a.tag as ally_tag,
           (SELECT COUNT(*) FROM planets WHERE owner_id = p.id) as actual_planets,
           (SELECT SUM(population) FROM planets WHERE owner_id = p.id) as actual_pop
    FROM players p
    LEFT JOIN alliances a ON p.alliance_id = a.id
    WHERE p.id = ?
`);
function getPlayerFullById(id) {
    return getPlayerFullByIdStmt.get(id);
}

const getPlayerFullByNameStmt = db.prepare(`
    SELECT p.*, a.tag as ally_tag,
           (SELECT COUNT(*) FROM planets WHERE owner_id = p.id) as actual_planets,
           (SELECT SUM(population) FROM planets WHERE owner_id = p.id) as actual_pop
    FROM players p
    LEFT JOIN alliances a ON p.alliance_id = a.id
    WHERE p.name LIKE ?
`);
function getPlayerFullByName(name) {
    return getPlayerFullByNameStmt.get(name);
}

// Roster queries must retain members with missing origins and unmapped systems. Callers
// classify these as unknown rather than letting a JOIN quietly shrink the alliance.
const getAllianceOriginPlayersBriefStmt = db.prepare(`
    SELECT p.id, p.name, p.biology, p.science_level, p.origin_system,
           s.id AS mapped_origin_system, s.x, s.y
    FROM players p
    JOIN alliances a ON p.alliance_id = a.id
    LEFT JOIN systems s ON p.origin_system = s.id
    WHERE a.tag = ?
    ORDER BY p.name COLLATE NOCASE, p.id
`);
function getAllianceOriginPlayersBrief(tag) {
    return getAllianceOriginPlayersBriefStmt.all(tag);
}

const getAllianceOriginPlayersDetailedStmt = db.prepare(`
    SELECT p.id, p.name, p.biology, p.science_level, p.energy, p.race_speed, p.origin_system,
           s.id as orig_sys_id, s.x as orig_x, s.y as orig_y
    FROM players p
    JOIN alliances a ON p.alliance_id = a.id
    LEFT JOIN systems s ON p.origin_system = s.id
    WHERE a.tag = ?
    ORDER BY p.name COLLATE NOCASE, p.id
`);
function getAllianceOriginPlayersDetailed(tag) {
    return getAllianceOriginPlayersDetailedStmt.all(tag);
}

// Consolidates discord_bot.js's !battlecalc --def and --atk lookups (byte-identical SQL in
// the original code — see Global Constraints exception #1).
const getPlayerCombatStatsStmt = db.prepare(`SELECT name, level, physics, mathematics, race_attack, race_defense FROM players WHERE name LIKE ?`);
function getPlayerCombatStats(name) {
    return getPlayerCombatStatsStmt.get(name);
}

// --- players: write (admin.js) ---

const deleteAllPlayersStmt = db.prepare(`DELETE FROM players`);
function deleteAllPlayers() {
    deleteAllPlayersStmt.run();
}

// --- players: read (trade.js) ---

const getPlayerIdByNameStmt = db.prepare(`SELECT id FROM players WHERE name = ? COLLATE NOCASE`);
function getPlayerIdByName(name) {
    return getPlayerIdByNameStmt.get(name);
}

// --- players: read (search.js) ---

const searchPlayersByNameOrIdStmt = db.prepare(`
    SELECT p.id, p.name, a.tag as alliance_tag
    FROM players p
    LEFT JOIN alliances a ON p.alliance_id = a.id
    WHERE p.name LIKE ? OR CAST(p.id AS TEXT) = ?
    LIMIT 20
`);
function searchPlayersByNameOrId(likeTerm, exactId) {
    return searchPlayersByNameOrIdStmt.all(likeTerm, exactId);
}

// --- players: read (incoming.js) ---

// Arity varies per call (ids length), prepared fresh each call.
function getPlayerStatsByIds(ids) {
    if (!ids.length) return [];
    const placeholders = ids.map(() => '?').join(',');
    return db.prepare(`
        SELECT p.id, p.name, p.level, p.has_intel,
               p.race_speed, p.race_attack, p.race_defense,
               p.physics, p.mathematics, p.energy, p.intel_updated_at, p.joined, p.battle_race_not_before,
               a.tag AS alliance_tag
        FROM players p
        LEFT JOIN alliances a ON p.alliance_id = a.id
        WHERE p.id IN (${placeholders})
    `).all(...ids);
}

const STAT_COLS = `id, race_attack, race_defense, physics, mathematics, science_level, level,
                   has_intel, intel_updated_at, joined, battle_race_not_before`;

const getPlayerCombatStatsByIdStmt = db.prepare(`SELECT ${STAT_COLS} FROM players WHERE id = ?`);
function getPlayerCombatStatsById(id) {
    return getPlayerCombatStatsByIdStmt.get(id);
}

// Consolidates incoming.js's attachWinChances enemy-by-name fallback and its per-defender
// statStmt loop (byte-identical SQL in the original code — see Global Constraints exception #2).
const getPlayerCombatStatsByNameStmt = db.prepare(`SELECT ${STAT_COLS} FROM players WHERE LOWER(name) = ?`);
function getPlayerCombatStatsByName(name) {
    return getPlayerCombatStatsByNameStmt.get(name);
}

const getPlayerWithAllianceByNameLowerStmt = db.prepare(`
    SELECT p.id, p.name, p.level, p.has_intel, p.race_speed, p.race_attack, p.race_defense,
           p.physics, p.mathematics, p.energy, p.intel_updated_at, p.joined, p.battle_race_not_before, a.tag AS alliance_tag
    FROM players p LEFT JOIN alliances a ON p.alliance_id = a.id
    WHERE LOWER(p.name) = ?
`);
function getPlayerWithAllianceByNameLower(name) {
    return getPlayerWithAllianceByNameLowerStmt.get(name);
}

// --- players: read (interceptors.js) ---

const getPlayerAllianceIdByNameStmt = db.prepare(`SELECT alliance_id FROM players WHERE name = ? COLLATE NOCASE`);
function getPlayerAllianceIdByName(name) {
    return getPlayerAllianceIdByNameStmt.get(name);
}

// Where a colony ship launches from, absent any other tracking of where a player's colony
// ships actually sit (v1 — see routes/intel.js's colonize-launch-windows route).
// home_system_id/home_planet_index only populate from a profile scrape that could see the
// player's planets (player-parser.js). Without one there is no launch planet to name: the
// origin system is known from the API, but which planet in it is not. This used to answer
// "planet #1" there, and players do not start on #1, so a short hop inside the home system
// came out hours wrong (2026-11-23: 4h51m early). planet_index is null until a home is
// known, and the caller must say so rather than compute a time.
const getPlayerLaunchOriginStmt = db.prepare(`
    SELECT COALESCE(p.home_system_id, p.origin_system) AS system_id,
           CASE WHEN p.home_system_id IS NOT NULL THEN p.home_planet_index END AS planet_index,
           s.x, s.y
    FROM players p
    JOIN systems s ON s.id = COALESCE(p.home_system_id, p.origin_system)
    WHERE p.id = ? AND s.x IS NOT NULL AND s.y IS NOT NULL
`);
function getPlayerLaunchOrigin(playerId) {
    return getPlayerLaunchOriginStmt.get(playerId);
}

// Two fixed variants of interceptors.js's dynamic WHERE clause for the `homes` query —
// same pattern as fleets.js's getInterceptFleetsByAlliance/getInterceptFleetsByActiveUsers.
const getInterceptHomesByAllianceStmt = db.prepare(`
    SELECT p.name AS owner_name, p.energy, p.race_speed, p.economy,
           COALESCE(p.home_planet_index, 1) AS launch_planet,
           (p.home_system_id IS NOT NULL AND p.home_planet_index IS NOT NULL) AS home_known,
           ams.production_points, ams.astro_dollars,
           s.x AS sx, s.y AS sy
    FROM players p
    JOIN alliance_member_stats ams ON ams.player_id = p.id
    JOIN systems s ON s.id = COALESCE(p.home_system_id, p.origin_system)
    WHERE p.alliance_id = @aid AND s.x IS NOT NULL AND s.y IS NOT NULL
`);
function getInterceptHomesByAlliance(allianceId) {
    return getInterceptHomesByAllianceStmt.all({ aid: allianceId });
}

const getInterceptHomesByActiveUsersStmt = db.prepare(`
    SELECT p.name AS owner_name, p.energy, p.race_speed, p.economy,
           COALESCE(p.home_planet_index, 1) AS launch_planet,
           (p.home_system_id IS NOT NULL AND p.home_planet_index IS NOT NULL) AS home_known,
           ams.production_points, ams.astro_dollars,
           s.x AS sx, s.y AS sy
    FROM players p
    JOIN alliance_member_stats ams ON ams.player_id = p.id
    JOIN systems s ON s.id = COALESCE(p.home_system_id, p.origin_system)
    WHERE LOWER(p.name) IN (SELECT LOWER(game_name) FROM app_users WHERE is_active = 1) AND s.x IS NOT NULL AND s.y IS NOT NULL
`);
function getInterceptHomesByActiveUsers() {
    return getInterceptHomesByActiveUsersStmt.all({});
}

// --- players / player_name_history: write (game API integration) ---

const getPlayerNameStmt = db.prepare(`SELECT name FROM players WHERE id = ?`);
function getPlayerName(id) {
    return getPlayerNameStmt.get(id);
}

const recordNameChangeStmt = db.prepare(`INSERT INTO player_name_history (player_id, old_name) VALUES (?, ?)`);
function recordNameChange(playerId, oldName) {
    recordNameChangeStmt.run(playerId, oldName);
}

// Logs the OLD name to player_name_history before a write changes it — the within-round
// complement to round-archive.js's across-round alias tracking. Call this immediately
// before any statement that sets players.name, for every source (scrape or API).
function recordNameChangeIfDifferent(id, newName) {
    if (!newName) return;
    const current = getPlayerName(id);
    if (current && current.name && current.name !== newName) {
        recordNameChange(id, current.name);
    }
}

// Read-only snapshot of a player's currently-stored race_* columns (plus has_intel) — used
// to enforce the "race is write-once per round" rule at the route layer (see
// upsertPlayerFromApiDetail's caller in sync.js). has_intel is included deliberately: the
// race_* columns default to 0 (not NULL) for every freshly-created player row, so a plain
// "is this column non-null" test would treat every player as already having race on record
// and lock in zeros forever. has_intel is only ever set to 1 alongside a genuine race write
// (both are governed by the same CASE guard), so it is the real "race is on record yet?"
// signal — not the raw column value.
const getPlayerRaceValuesStmt = db.prepare(`
    SELECT race_growth, race_science, race_culture, race_production, race_speed,
           race_attack, race_defense, race_trader, race_sul, has_intel, intel_updated_at, joined, battle_race_not_before
    FROM players WHERE id = ?
`);
function getPlayerRaceValues(id) {
    return getPlayerRaceValuesStmt.get(id);
}

// ListPlayer-sourced upsert: writes only the fields the bulk list actually returns. Never
// touches home_planet_id/total_*/idle_time/eco_bonus/intel columns — the bulk list has no
// data for them, and this must not risk nulling out what a deeper scrape already knows.
// joined/country/ranking use COALESCE(excluded.x, players.x): ListPlayer can legitimately
// omit these per-player (unranked, no recorded join date) and a straight overwrite would
// silently null out a previously-known value (same pattern as Plan 1's systems fix and
// upsertPlayerFromApiDetail below). name/alliance_id/level/points/is_active_player are
// expected to always be present in a ListPlayer response, so they stay straight overwrites.
const upsertPlayerFromApiListStmt = db.prepare(`
    INSERT INTO players (id, name, alliance_id, level, points, ranking, country, is_active_player, joined)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, alliance_id=excluded.alliance_id, level=excluded.level,
        points=excluded.points,
        ranking=COALESCE(excluded.ranking, players.ranking),
        country=COALESCE(excluded.country, players.country),
        is_active_player=excluded.is_active_player,
        joined=COALESCE(excluded.joined, players.joined),
        updated_at=CURRENT_TIMESTAMP
`);
function upsertPlayerFromApiList(id, name, allianceId, level, points, ranking, country, isActivePlayer, joined) {
    db.transaction(() => {
        upsertPlayerFromApiListStmt.run(id, name, allianceId, level, points, ranking, country, isActivePlayer, applyJoinedTransition(id, joined));
    })();
}

// New-player announcement queue, mirroring battle_reports.announced (see
// routes/sync.js's /sync/battle-reports handler): driven from the column, not from this
// sync batch, so a player who joined before the Discord channel was configured still gets
// announced once it is. joined IS NOT NULL guards against announcing rows the API listed
// without ever supplying a join date (nothing to put in the embed). joined != 'N/A' guards
// against a second, distinct case: the API returns the literal string "N/A" (not null) for
// a player who has RESIGNED and not yet rejoined this round — a real player, but not a new
// one, so it must not satisfy the "has a join date" check the way a real ISO timestamp does.
// If they do rejoin, the API starts sending a real joinedAt again, which overwrites 'N/A' via
// upsertPlayerFromApiList's COALESCE (COALESCE only keeps the old value when the NEW one is
// null, and a real join date is non-null) — so this row becomes eligible again on its own.
const getPendingNewPlayerAnnouncementsStmt = db.prepare(`
    SELECT p.id, p.name, p.alliance_id, a.tag as alliance_tag, p.joined
    FROM players p
    LEFT JOIN alliances a ON a.id = p.alliance_id
    WHERE p.announced_new_player = 0 AND p.joined IS NOT NULL AND p.joined != 'N/A'
    ORDER BY p.joined ASC
`);
function getPendingNewPlayerAnnouncements() {
    return getPendingNewPlayerAnnouncementsStmt.all();
}

const markNewPlayerAnnouncedStmt = db.prepare(`UPDATE players SET announced_new_player = 1 WHERE id = ?`);
function markNewPlayerAnnounced(id) {
    markNewPlayerAnnouncedStmt.run(id);
}

// Player/{id}-sourced upsert: same has_intel-CASE-guard shape as upsertPlayerFull above,
// a SEPARATE statement (not shared) that never touches home_planet_id/total_*/idle_time/
// eco_bonus — those are scrape-only, the API detail response has no data for them.
const upsertPlayerFromApiDetailStmt = db.prepare(`
    INSERT INTO players (
        id, name, alliance_id, level,
        level_progress_percent, xp_earned_in_level, xp_required_for_next_level,
        xp_remaining_to_next_level, total_xp,
        points, ranking, country,
        is_active_player, joined, logins, last_activity_at, last_login_at, resigned_at,
        number_of_battles, battle_luckiness, multi_status, is_top_permanent_ranker,
        has_supporter_badge, supporter_type,
        biology, economy, energy, mathematics, physics, social, trade_revenue, artefact,
        race_growth, race_science, race_culture, race_production, race_speed, race_attack,
        race_defense, race_trader, race_sul, has_intel, intel_updated_at, origin_system
    ) VALUES (
        @id, @name, @alliance_id, @level,
        @level_progress_percent, @xp_earned_in_level, @xp_required_for_next_level,
        @xp_remaining_to_next_level, @total_xp,
        @points, @ranking, @country,
        @is_active_player, @joined, @logins, @last_activity_at, @last_login_at, @resigned_at,
        @number_of_battles, @battle_luckiness, @multi_status, @is_top_permanent_ranker,
        @has_supporter_badge, @supporter_type,
        @biology, @economy, @energy, @mathematics, @physics, @social, @trade_revenue, @artefact,
        @race_growth, @race_science, @race_culture, @race_production, @race_speed, @race_attack,
        @race_defense, @race_trader, @race_sul, @has_intel,
        CASE WHEN @has_intel = 1 THEN CURRENT_TIMESTAMP ELSE NULL END,
        @origin_system
    ) ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, alliance_id=excluded.alliance_id, level=excluded.level,
        level_progress_percent=excluded.level_progress_percent,
        xp_earned_in_level=excluded.xp_earned_in_level,
        xp_required_for_next_level=excluded.xp_required_for_next_level,
        xp_remaining_to_next_level=excluded.xp_remaining_to_next_level,
        total_xp=excluded.total_xp,
        points=excluded.points, ranking=excluded.ranking, country=excluded.country,
        is_active_player=excluded.is_active_player, joined=excluded.joined, logins=excluded.logins,
        last_activity_at=excluded.last_activity_at, last_login_at=excluded.last_login_at,
        resigned_at=excluded.resigned_at, number_of_battles=excluded.number_of_battles,
        battle_luckiness=excluded.battle_luckiness, multi_status=excluded.multi_status,
        is_top_permanent_ranker=excluded.is_top_permanent_ranker,
        has_supporter_badge=excluded.has_supporter_badge, supporter_type=excluded.supporter_type,
        updated_at=CURRENT_TIMESTAMP,
        -- COALESCE, never a plain overwrite: the game only reveals an origin for a system we
        -- currently have vision of, so it goes absent again the moment a fleet drifts out of
        -- range. Losing sight of somebody does not un-know where they started.
        origin_system = COALESCE(excluded.origin_system, players.origin_system),

        biology = CASE WHEN excluded.has_intel = 1 THEN excluded.biology ELSE players.biology END,
        economy = CASE WHEN excluded.has_intel = 1 THEN excluded.economy ELSE players.economy END,
        energy = CASE WHEN excluded.has_intel = 1 THEN excluded.energy ELSE players.energy END,
        mathematics = CASE WHEN excluded.has_intel = 1 THEN excluded.mathematics ELSE players.mathematics END,
        physics = CASE WHEN excluded.has_intel = 1 THEN excluded.physics ELSE players.physics END,
        social = CASE WHEN excluded.has_intel = 1 THEN excluded.social ELSE players.social END,
        trade_revenue = CASE WHEN excluded.has_intel = 1 THEN excluded.trade_revenue ELSE players.trade_revenue END,
        artefact = CASE WHEN excluded.has_intel = 1 THEN excluded.artefact ELSE players.artefact END,
        race_growth = CASE WHEN excluded.has_intel = 1 THEN excluded.race_growth ELSE players.race_growth END,
        race_science = CASE WHEN excluded.has_intel = 1 THEN excluded.race_science ELSE players.race_science END,
        race_culture = CASE WHEN excluded.has_intel = 1 THEN excluded.race_culture ELSE players.race_culture END,
        race_production = CASE WHEN excluded.has_intel = 1 THEN excluded.race_production ELSE players.race_production END,
        race_speed = CASE WHEN excluded.has_intel = 1 THEN excluded.race_speed ELSE players.race_speed END,
        race_attack = CASE WHEN excluded.has_intel = 1 THEN excluded.race_attack ELSE players.race_attack END,
        race_defense = CASE WHEN excluded.has_intel = 1 THEN excluded.race_defense ELSE players.race_defense END,
        race_trader = CASE WHEN excluded.has_intel = 1 THEN excluded.race_trader ELSE players.race_trader END,
        race_sul = CASE WHEN excluded.has_intel = 1 THEN excluded.race_sul ELSE players.race_sul END,
        intel_updated_at = CASE WHEN excluded.has_intel = 1 THEN CURRENT_TIMESTAMP ELSE players.intel_updated_at END,
        has_intel = CASE WHEN excluded.has_intel = 1 THEN 1 ELSE players.has_intel END
`);
function upsertPlayerFromApiDetail(player) {
    // origin_system and the level_progress_percent/xp_* fields are defaulted here rather
    // than demanded of every caller: better-sqlite3 throws "Missing named parameter" when a
    // key the statement mentions is merely absent (the same trap that once crashed every
    // detail sync over race_growth — see the statement's own note), and a caller with
    // nothing to report for them (older test fixtures, a payload from before the API v1
    // playerLevelDetails change) should not have to know that. origin_system is COALESCEd
    // away in the upsert so a null never erases a known origin; the xp_*/level_progress_
    // percent columns have no such guard and are plain-overwritten, same as level itself.
    db.transaction(() => {
        const joined = applyJoinedTransition(player.id, player.joined);
        upsertPlayerFromApiDetailStmt.run({
            origin_system: null,
            level_progress_percent: null, xp_earned_in_level: null,
            xp_required_for_next_level: null, xp_remaining_to_next_level: null, total_xp: null,
            ...player,
            joined, has_intel: joined === 'N/A' ? 0 : player.has_intel,
        });
    })();
}

// When is a player's Player/{id} detail stale enough to re-scan? ONE predicate, shared by
// the claim query and the status-line count below so the two can never disagree.
//
// Floored at 6 hours: without a floor the queue never empties even once every player was
// scanned seconds ago, so the background sweep burns its budget forever re-scanning
// slow-changing fields instead of yielding once the roster is genuinely fresh.
//
// Tiered since issue #155: last_activity_at is only ever refreshed by this sweep, and the
// idle display is "now - last_activity_at" at render time. A player who logs in and plays
// AFTER their sweep therefore reads as idle for up to 6 hours (plus queue time) while they
// are visibly active. A player whose last known activity was within 24 h of their scan is
// "in play" and goes stale after 1 hour instead; long-idle players keep the 6-hour floor.
// datetime(last_activity_at) parses the API's offset-ISO stamp ("...T...+02:00") correctly;
// an unparseable value makes the comparison NULL and the player falls back to the 6-hour
// rule. Used only for the "fresh/stale" status line now (see below) — the claim query
// itself no longer filters on this, see getStalePlayerIdsForApiScanStmt's own comment.
const API_SCAN_STALE_SQL = `(
    last_api_scan_at IS NULL
    OR last_api_scan_at < datetime('now', '-6 hours')
    OR (last_api_scan_at < datetime('now', '-1 hours')
        AND datetime(last_activity_at) >= datetime(last_api_scan_at, '-24 hours'))
)`;

// A SHORT staleness floor — CLAIM_STALE_FLOOR_MINUTES, currently a few minutes — not the
// old 6h/1h tiers. #170 removed the floor entirely on the theory that one browser's sweep
// is bounded by its own account's 200/5min budget (see docs/game-api.md), so an extra gate
// here could only ever leave the roster MORE stale, never save anything real. That
// reasoning missed the case where several members have the hub open at once: confirmed
// live (2026-09-11), with the roster fully caught up (0 stale) and NOTHING left to
// usefully re-scan, four simultaneously-active accounts still burned 555 Player/{id}
// calls between them in a few minutes — each account's own sweep has no idea another
// account just refreshed the same player seconds ago, so with no floor at all they just
// take turns re-scanning each other's work forever. A few minutes' floor stops that
// specific waste (immediately re-claiming something anyone scanned moments ago) while
// staying far fresher than the pre-#170 baseline.
//
// joined='N/A' is the game's OWN signal for "this account has resigned" (see the comment
// on getJoinedDates/queueNewPlayers above) — confirmed live (2026-09-11): Player/{id}
// answers "Unable to find player with id: ..." for these, every single time, forever,
// until the game itself starts sending a real joinedAt again on a rejoin (which already
// flows through the ListPlayer sync independently of this sweep). Excluding them here is
// the difference between a resigned account quietly costing nothing and it burning one
// guaranteed-to-fail call every cycle, forever, right alongside real players who actually
// benefit from being re-scanned.
const CLAIM_STALE_FLOOR_MINUTES = 3;

const getStalePlayerIdsForApiScanStmt = db.prepare(`
    SELECT id FROM players
    WHERE (joined IS NULL OR joined != 'N/A')
      AND (last_api_scan_at IS NULL OR last_api_scan_at < datetime('now', '-' || @floorMinutes || ' minutes'))
    ORDER BY (last_api_scan_at IS NULL) DESC, last_api_scan_at ASC
    LIMIT @limit
`);
function getStalePlayerIdsForApiScan(limit) {
    return getStalePlayerIdsForApiScanStmt.all({ floorMinutes: CLAIM_STALE_FLOOR_MINUTES, limit }).map(r => r.id);
}

// Arity varies per call (ids length) — prepared fresh each call, same reasoning as
// systems.js's getSystemsByIds/alliances.js's deleteStaleAllianceMembers.
function markPlayersApiScanned(ids) {
    if (!ids.length) return;
    const placeholders = ids.map(() => '?').join(',');
    db.prepare(`UPDATE players SET last_api_scan_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`).run(...ids);
}

// Feeds the "Deep scan" button's status line — total roster size, how many haven't been
// scanned within API_SCAN_STALE_SQL's window (a much longer horizon than the claim
// query's own CLAIM_STALE_FLOOR_MINUTES — this is "worth telling a member about", not
// "eligible to claim"; a claim can and normally will hand out an id this call still
// considers fresh), and when the most recent claim of any size last touched a row.
const getPlayerApiScanStatsStmt = db.prepare(`
    SELECT
        (SELECT COUNT(*) FROM players) as total,
        (SELECT COUNT(*) FROM players WHERE ${API_SCAN_STALE_SQL}) as stale,
        (SELECT MAX(last_api_scan_at) FROM players) as last_scan_at
`);
function getPlayerApiScanStats() {
    return getPlayerApiScanStatsStmt.get();
}

// --- players: read (discord-commands.js) ---

const suggestPlayersByQueryStmt = db.prepare(`
    SELECT p.name, a.tag
    FROM players p LEFT JOIN alliances a ON a.id = p.alliance_id
    WHERE p.name LIKE ? ORDER BY LENGTH(p.name) ASC LIMIT ?
`);
function suggestPlayersByQuery(likeTerm, limit) {
    return suggestPlayersByQueryStmt.all(likeTerm, limit);
}

const suggestPlayersTopByPointsStmt = db.prepare(`
    SELECT p.name, a.tag
    FROM players p LEFT JOIN alliances a ON a.id = p.alliance_id
    ORDER BY p.points DESC LIMIT ?
`);
function suggestPlayersTopByPoints(limit) {
    return suggestPlayersTopByPointsStmt.all(limit);
}

// --- players: read (true-power.js, via routes/intel.js) ---

// Use the exact same observed-science selector as the member's TPx calculation (#161).
// A newer member sheet can raise the reference even before Player/{id} is scanned again;
// unscouted player placeholders and undated legacy sheets are not observations.
const { observedCombatSciences } = require('../utils/true-power');
const getCombatCeilingsStmt = db.prepare(`
    SELECT p.level, p.science_level, p.has_intel, p.physics, p.mathematics, p.intel_updated_at, p.joined, p.battle_race_not_before,
           s.physics AS sheet_physics, s.mathematics AS sheet_mathematics,
           s.sciences_updated_at AS sheet_sciences_updated_at
    FROM players p
    LEFT JOIN alliance_member_stats s ON s.player_id = p.id
`);
function getCombatCeilings() {
    const ceilings = { max_level: null, max_physics: null, max_science_level: null };
    for (const row of getCombatCeilingsStmt.all()) {
        const { physics } = observedCombatSciences(row);
        for (const [key, value] of [['max_level', row.level], ['max_physics', physics], ['max_science_level', row.science_level]]) {
            if (value != null) ceilings[key] = ceilings[key] == null ? value : Math.max(ceilings[key], value);
        }
    }
    return ceilings;
}

// --- MANUAL INTEL ENTRY (2026-09-16) ---
// Intel an ally handed us as a screenshot, typed in by a member. Writes the same columns a
// real capture writes — they ARE the same facts, just obtained differently — plus the source
// that says so, which is the whole reason this is a separate statement and not a reuse of
// upsertPlayerFull: that one's has_intel CASE guard exists to stop a sightless sync erasing
// intel, and this is the opposite situation, a deliberate write of values we cannot see.
//
// intel_updated_at is set to now, which is a claim about when the hub learned this, not when
// the ally captured it. That is the honest reading of a value with no timestamp on it, and
// it is why intel_source travels with it: a reader who knows the source can judge the age.
// race_trader and race_sul are deliberately absent — the game's Race Summary does not show
// them, so a screenshot cannot contain them, and writing 0 would be inventing data.
const saveManualIntelStmt = db.prepare(`
    UPDATE players SET
        biology = @biology, economy = @economy, energy = @energy,
        mathematics = @mathematics, physics = @physics, social = @social,
        trade_revenue = @trade_revenue, artefact = @artefact,
        race_growth = @race_growth, race_science = @race_science, race_culture = @race_culture,
        race_production = @race_production, race_speed = @race_speed,
        race_attack = @race_attack, race_defense = @race_defense,
        race_trader = @race_trader, race_sul = @race_sul,
        has_intel = 1,
        intel_updated_at = CURRENT_TIMESTAMP,
        intel_source = @intel_source,
        intel_entered_by = @intel_entered_by,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = @id
`);
function saveManualIntel(values) {
    return saveManualIntelStmt.run(values).changes;
}

module.exports = {
    saveManualIntel,
    joinedTransition,
    getWarRoomPlayers, getAllianceIntelPlayerIds, countPlayers, listPlayerIds, listPlayerNameIds, getFullPlayersDb, getJoinedDates,
    getAllianceTagForMembers, getVisionObservers, getPlayerWithPlanetCount,
    getPlayerLoginHistory, getPlayerLoginHeatmap, recordLoginSample, getPlayerLoginSamples,
    upsertPlayerBasic, getPlayerNameWithTag, getPlayerJoinedWithTag, getPlayerRestartCheck, playerExistsById, resetPlayerOnRestart,
    getIntelVisibility, setIntelVisibility, markIntelAnnounced,
    listAlliancePlayers, listUnaffiliatedPlayers, countUnaffiliatedPlayers,
    upsertPlayerFull, insertPlayerLogin, upsertAllianceMemberBasic, upsertPlayerNameOnly,
    BIO_THREAT_MARGIN_CONFIRMED, BIO_THREAT_MARGIN_SUSPECTED,
    getPlayerBiologyByName, getThreatPlayersByBiology, getThreatPlayersByScience,
    countThreatPlayersByBiology, countThreatPlayersByScience,
    getSystemVisionCandidates, getSystemVisionHoldings,
    getPlayerTravelStatsByName, countUnaffiliatedIntelPlayers, listUnaffiliatedIntelPlayers,
    listAllianceIntelPlayers, getPlayerFullById, getPlayerFullByName,
    getAllianceOriginPlayersBrief, getAllianceOriginPlayersDetailed, getPlayerCombatStats,
    deleteAllPlayers, getPlayerIdByName, searchPlayersByNameOrId, getPlayerStatsByIds,
    getPlayerCombatStatsById, getPlayerCombatStatsByName, getPlayerWithAllianceByNameLower,
    getPlayerAllianceIdByName, getInterceptHomesByAlliance, getInterceptHomesByActiveUsers,
    suggestPlayersByQuery, suggestPlayersTopByPoints,
    getPlayerName, recordNameChange, recordNameChangeIfDifferent, getPlayerRaceValues,
    upsertPlayerFromApiList, upsertPlayerFromApiDetail,
    getStalePlayerIdsForApiScan, markPlayersApiScanned, getPlayerApiScanStats,
    getPendingNewPlayerAnnouncements, markNewPlayerAnnounced,
    getPlayerLaunchOrigin,
    getCombatCeilings,
};
