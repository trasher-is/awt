const express = require('express');
const db = require('../database');
const systemsRepo = require('../repositories/systems');
const fleetsRepo = require('../repositories/fleets');
const plansRepo = require('../repositories/plans');
const playersRepo = require('../repositories/players');
const alliancesRepo = require('../repositories/alliances');
const battleReportsRepo = require('../repositories/battleReports');
const { parseBattleReportFilters, serializeBattleReportExport } = require('../utils/battle-report-export');
const usersRepo = require('../repositories/users');
const { requireAuth, requireAdmin } = require('./_middleware');
const { parseLocaleInt } = require('../../public/js/utils/parse-number.js');
const { parseTimestamp } = require('../../public/js/utils/sqlite-time.js');
const { splitThreats } = require('../utils/threat-vision');
const { classifySystemVision } = require('../utils/system-vision');
const { isCoordinate } = require('../../public/js/utils/vision-model.js');
const { previousNames, findByFormerName } = require('../utils/round-archive');
const { friendlyAllianceTags, ownAllianceTags } = require('../utils/friendly-alliance-tags');
const { truePowerForAllianceRow } = require('../utils/true-power');
const { hasCurrentIntel } = require('../../public/js/utils/battle-model');
const settingsRepo = require('../repositories/settings');
const systemClaimsRepo = require('../repositories/systemClaims');
const systemPlansRepo = require('../repositories/systemPlans');
const tradeInventoryRepo = require('../repositories/tradeInventory');
const savingsExpensesRepo = require('../repositories/savingsExpenses');
const router = express.Router();

// Shared by /intel/fleet-locations and /intel/player/:id (2026-09-20, war-tool groundwork):
// merges transports/colony_ships (from the player's latest ship-detail battle report) and
// last_battle_seen (the same source !lastseen uses) onto one
// fleetsRepo.getFleetLocationMatches row. See that repo function's own comment for what
// location_status means.
function enrichFleetMatch(f) {
    const extra = f.player_id != null ? battleReportsRepo.getLatestShipCompositionExtra(f.player_id) : null;
    const lastSeen = f.player_id != null ? battleReportsRepo.getRecentPlanets(f.player_id, 1)[0] : null;
    const lastSeenSystem = lastSeen ? systemsRepo.getFullSystem(lastSeen.system_id) : null;
    return {
        ...f,
        transports: extra ? extra.transports : null,
        colony_ships: extra ? extra.colony_ships : null,
        composition_source_id: extra ? extra.source_id : null,
        composition_at: extra ? extra.started_at : null,
        last_battle_seen: lastSeen ? {
            system_id: lastSeen.system_id, system_name: lastSeenSystem ? lastSeenSystem.name : null,
            planet_index: lastSeen.planet_index, occurred_at: lastSeen.occurred_at,
            source: lastSeen.source, source_id: lastSeen.source_id,
        } : null,
    };
}

// --- WHO USED TO BE CALLED THIS ---
// The reverse lookup. Searching for a name that no longer exists should find the account
// that used it, because "who was Elfenlied" is a question people actually ask and the
// answer — Chewie, id 39 — is the whole reason the archive exists.
router.get('/intel/former-names', requireAuth, (req, res) => {
    try {
        res.json({ success: true, results: findByFormerName(db, req.query.q) });
    } catch (err) {
        console.error('[DB Error] Former-name lookup failed:', err);
        res.status(500).json({ error: 'Former-name lookup failed' });
    }
});

// --- GET ENEMY DATA MATRIX FOR CHOSEN ALLIANCE ---
router.get('/intel/war-room/players', requireAuth, (req, res) => {
    const { alliance_id } = req.query;
    if (!alliance_id) return res.status(400).json({ error: 'Missing Alliance Identifier selection' });

    try {
        const players = playersRepo.getWarRoomPlayers(alliance_id);

        res.json({ success: true, players });
    } catch (err) {
        console.error("[DB Error] Failed to execute query array for War Room Matrix:", err);
        res.status(500).json({ error: 'Failed to pull target metrics record dataset' });
    }
});

// --- GET PLAYER INTEL STATUS FOR ALLIANCE PROFILE INJECTION ---
router.get('/alliance-intel/:allianceId', requireAuth, (req, res) => {
    try {
        const allianceId = req.params.allianceId;
        const rows = playersRepo.getAllianceIntelPlayerIds(allianceId);

        const intelIds = rows.map(row => row.id);
        res.json(intelIds);
    } catch (err) {
        console.error('Failed to fetch alliance intel flags:', err);
        res.status(500).json({ error: 'Database error' });
    }
});

// --- INTEL HUB STATS ---
router.get('/intel/summary', requireAuth, (req, res) => {
    try {
        const systems = systemsRepo.countSystems();
        const planets = systemsRepo.countPlanets();
        const players = playersRepo.countPlayers();
        const alliances = alliancesRepo.countAlliances();
        const fleets = fleetsRepo.countFleets();

        res.json({ success: true, systems, planets, players, alliances, fleets });
    } catch (err) {
        console.error("[DB Error] Failed to fetch intel summary:", err);
        res.status(500).json({ error: 'Failed to fetch summary' });
    }
});

// --- NAME/TAG -> ID, FOR THE SIDEBAR'S GAME LINKS ---
// Several tools only know a player's name or an alliance's tag (Defence, Land Rush, the
// Galaxy Archive), but the game's profile pages are addressed by id. The browser loads this
// once (game-links.js) and links what it can resolve. Small: one row per player/alliance.
router.get('/intel/link-index', requireAuth, (req, res) => {
    try {
        res.json({
            success: true,
            players: playersRepo.listPlayerNameIds().map(p => [p.id, p.name]),
            alliances: alliancesRepo.listAllianceTagIds().map(a => [a.id, a.tag]),
        });
    } catch (err) {
        console.error('[DB Error] Failed to build the link index:', err);
        res.status(500).json({ error: 'Failed to build the link index' });
    }
});

// --- GET ALL SYSTEMS FOR MASS SCAN ---
router.get('/systems', requireAuth, (req, res) => {
    try {
        const systems = systemsRepo.listSystemIds();
        res.json({ success: true, systems: systems.map(s => s.id) });
    } catch (err) {
        console.error("[DB Error] Failed to fetch system list:", err);
        res.status(500).json({ error: 'Failed to fetch systems' });
    }
});

// --- GET ALL PLAYERS FOR MASS SCAN ---
router.get('/players', requireAuth, (req, res) => {
    try {
        // We only scan players we actually know about from system/alliance mapping
        const playersList = playersRepo.listPlayerIds();
        res.json({ success: true, players: playersList.map(p => p.id) });
    } catch (err) {
        console.error("[DB Error] Failed to fetch player list:", err);
        res.status(500).json({ error: 'Failed to fetch players' });
    }
});

// --- GET FULL SYSTEM INTEL (Planets, Fleets, History, Plans) ---
router.get('/intel/system/:id', requireAuth, (req, res) => {
    try {
        const sysId = req.params.id;

        // 0. Get the system's own name/coords — used by the sidebar header ("System Data
        // - #4 Meboula") and the out-of-vision synthetic page's heading. null when the
        // system has never been indexed at all, which callers must handle gracefully.
        const system = systemsRepo.getFullSystem(sysId) || null;

        // 1. Get Planets & Owners (Updated to grab joined Guarded Ranking values)
        const planets = systemsRepo.getSystemPlanetsWithIntel(sysId);

        // 2. Get Fleets
        const fleets = fleetsRepo.getFleetsForSystem(sysId);

        // 3. Get History (Last 10 events) - FIXED: Removed event_types table dependency
        const history = systemsRepo.getPlanetHistory(sysId);

        // 4. Get Plans
        const plans = plansRepo.getPlansForSystem(sysId);

        res.json({ success: true, system, planets, fleets, history, plans });
    } catch (err) {
        console.error("[DB Error] Failed to fetch system intel:", err);
        res.status(500).json({ error: 'Failed to fetch intel' });
    }
});

// --- FLEET LAUNCH TARGET DOSSIER ---
// Everything the hub knows about ONE destination planet, for the launch-form injection
// (public/js/core/page-injections.js's initFleetLaunchTargetDossier). The client already
// triggered a live DOM scan (scrapeSystemById) and its sync landed before this is called,
// so "system.observed_at" here is as fresh as vision of the target allows — this route
// itself never scans anything, it only reads back whatever's on file.
router.get('/intel/target-dossier', requireAuth, (req, res) => {
    try {
        const systemId = parseInt(req.query.systemId, 10);
        const planetIndex = parseInt(req.query.planetIndex, 10);
        if (!Number.isInteger(systemId) || systemId <= 0
            || !Number.isInteger(planetIndex) || planetIndex < 1 || planetIndex > 12) {
            return res.status(400).json({ error: 'systemId and planetIndex (1-12) are required' });
        }

        const systemRow = systemsRepo.getFullSystem(systemId);
        const system = systemRow
            ? { id: systemRow.id, name: systemRow.name, x: systemRow.x, y: systemRow.y, observed_at: systemRow.observed_at }
            : null;

        const planet = systemsRepo.getSystemPlanetsWithIntel(systemId)
            .find(p => p.planet_index === planetIndex) || null;

        // "Ally" per the launch-form dossier means a RAID teammate specifically (so you know
        // someone else is already headed to your exact target) — the narrower ownAllianceTags,
        // not the friendly/NAP-inclusive set the closed-system checks use elsewhere.
        const ownTags = ownAllianceTags();
        const fleets = fleetsRepo.getFleetsForSystem(systemId)
            .filter(f => f.planet_index === planetIndex)
            .map(f => ({ ...f, is_own_alliance: !!(f.alliance_tag && ownTags.has(String(f.alliance_tag).toUpperCase())) }));

        const recentBattles = battleReportsRepo.getRecentBattlesAtPlanet(systemId, planetIndex, { sinceDays: 1, limit: 5 });

        res.json({ success: true, system, planet, fleets, recentBattles });
    } catch (err) {
        console.error('[DB Error] Failed to fetch target dossier:', err);
        res.status(500).json({ error: 'Failed to fetch target dossier' });
    }
});

// --- SYSTEM PLAN (2026-09-16) ---
// Powers the collapsed panel page-injections.js adds to the live system-map page. Write
// happens only through the !splan bot command (discord_bot.js) — there is no web write
// path, since only admins may create/edit and the bot already has the account-linking and
// role checks it needs. Gated on the app_settings toggle so a disabled feature fetches and
// shows nothing, not merely hides an empty panel client-side.
function systemPlansEnabled() {
    const row = settingsRepo.getSetting('system_plans_enabled');
    return !!(row && row.value === '1');
}
function parseSystemIdParam(req, res) {
    const systemId = parseInt(req.params.systemId, 10);
    if (!Number.isInteger(systemId) || systemId <= 0) {
        res.status(400).json({ error: 'Invalid system id' });
        return null;
    }
    return systemId;
}

router.get('/intel/system-plan/:systemId', requireAuth, (req, res) => {
    try {
        const systemId = parseSystemIdParam(req, res);
        if (systemId === null) return;
        if (!systemPlansEnabled()) return res.json({ success: true, enabled: false, plan: null });

        res.json({ success: true, enabled: true, plan: systemPlansRepo.getSystemPlan(systemId) });
    } catch (err) {
        console.error('[DB Error] Failed to fetch system plan:', err);
        res.status(500).json({ error: 'Failed to fetch system plan' });
    }
});

// --- SYSTEM PLAN: web write path (2026-09-16e) ---
// !splan (discord_bot.js) used to be the only way to write one. Both paths now share
// systemPlansRepo directly — same upsert, same admin gate, same SYSTEM_PLAN_MAX_LENGTH —
// so a plan created from one surface is fully editable from the other with no format
// mismatch to work around.
router.post('/intel/system-plan/:systemId', requireAuth, requireAdmin, (req, res) => {
    try {
        const systemId = parseSystemIdParam(req, res);
        if (systemId === null) return;
        if (!systemPlansEnabled()) return res.status(403).json({ error: 'System plans are turned off — enable them in the Command Center first' });

        const note = typeof (req.body && req.body.note) === 'string' ? req.body.note.trim() : '';
        if (!note) return res.status(400).json({ error: 'Plan text cannot be empty' });
        if (note.length > systemPlansRepo.SYSTEM_PLAN_MAX_LENGTH) {
            return res.status(400).json({ error: `Plan text is capped at ${systemPlansRepo.SYSTEM_PLAN_MAX_LENGTH} characters (${note.length} given) — the same limit the Discord editor enforces` });
        }

        const plan = systemPlansRepo.upsertSystemPlan(systemId, note, req.session.userId);
        res.json({ success: true, plan });
    } catch (err) {
        console.error('[DB Error] Failed to save system plan:', err);
        res.status(500).json({ error: 'Failed to save system plan' });
    }
});

router.delete('/intel/system-plan/:systemId', requireAuth, requireAdmin, (req, res) => {
    try {
        const systemId = parseSystemIdParam(req, res);
        if (systemId === null) return;
        // Matches !splan del's own gate (discord_bot.js) — off means off for every write,
        // deletion included, not just new plans.
        if (!systemPlansEnabled()) return res.status(403).json({ error: 'System plans are turned off — enable them in the Command Center first' });

        const removed = systemPlansRepo.deleteSystemPlan(systemId);
        if (!removed) return res.status(404).json({ error: 'No plan on record for this system' });
        res.json({ success: true });
    } catch (err) {
        console.error('[DB Error] Failed to delete system plan:', err);
        res.status(500).json({ error: 'Failed to delete system plan' });
    }
});

// --- FULL DATABASE ENDPOINTS ---
router.get('/intel/players', requireAuth, (req, res) => {
    try {
        // Fetch every player, join their alliance tag, and count how many planets they own in our DB
        const players = playersRepo.getFullPlayersDb();

        res.json({ success: true, players });
    } catch (err) {
        console.error("[DB Error] Failed to fetch full player DB:", err);
        res.status(500).json({ error: 'Failed to fetch players' });
    }
});

// Get Full Systems Database
router.get('/intel/systems_db', requireAuth, (req, res) => {
    try {
        const systems = systemsRepo.getSystemsDbSummary();

        res.json({ success: true, systems });
    } catch (err) {
        console.error("[DB Error] Failed to fetch full system DB:", err);
        res.status(500).json({ error: 'Failed to fetch systems' });
    }
});

// --- GALAXY ARCHIVE MAP ---
// Everything the map panel draws, in one request.
//
// It is deliberately NOT the planets database with a canvas on top. planets_db returns
// every planet row in the archive and the map needs one summary per system, so building
// it here keeps a galaxy's worth of rows on this side of the wire instead of shipping
// megabytes to a browser that would immediately reduce them.
//
// ─── WHAT THIS MAP IS, AND WHAT IT IS NOT ─────────────────────────────────────
// The game already draws a live map, and public/js/core/spy.js already annotates it. This
// one exists for what that map cannot show: the whole galaxy at once, systems currently
// out of vision, and ownership as of the last time anybody looked — with the age of that
// answer visible rather than implied.
//
// The two halves of the data have very different coverage, and the panel has to say so:
//   • coordinates are COMPLETE. galaxy-parser.js reads them from the travel calculator's
//     system dropdown, which lists every system in the galaxy whether or not it has ever
//     been scanned.
//   • contents are whatever has been scanned. A system with no planet rows is not an
//     empty system, it is an unvisited one, and drawing those two the same way would
//     turn a gap in our intel into a claim about the galaxy.
router.get('/intel/galaxy-map', requireAuth, (req, res) => {
    try {
        const systems = systemsRepo.getGalaxyMapSystems();

        // One row per (system, owning alliance). owner_id is NULL for a planet seen to be
        // unowned, and also for one whose owner has never been scraped — those are counted
        // separately as `free` and `unknown` rather than merged into "nobody".
        const ownership = systemsRepo.getGalaxyMapOwnership();

        // The alliance this hub belongs to: the members whose stats have been collected.
        // alliance_member_stats is what the existing alliance-vision overlay treats as
        // "us", so the map agrees with it rather than inventing a second definition.
        const memberIds = alliancesRepo.getAllianceMemberStatIds().map(r => r.player_id);
        const ownTag = (playersRepo.getAllianceTagForMembers(memberIds) || {}).tag || null;

        // Observers for the vision layer. Radius is NOT computed here — the rule lives in
        // public/js/utils/vision-model.js and is applied once, on the client, so the map
        // and Discord cannot drift apart again.
        const observers = playersRepo.getVisionObservers(memberIds);

        const bySystem = new Map();
        for (const row of ownership) {
            let entry = bySystem.get(row.system_id);
            if (!entry) {
                entry = { known: 0, free: 0, unaligned: 0, sieged: 0, owners: [], lastSeen: null };
                bySystem.set(row.system_id, entry);
            }
            entry.known += row.planets;
            entry.free += row.free_planets;
            entry.sieged += row.sieged_planets;
            if (row.last_seen && (!entry.lastSeen || row.last_seen > entry.lastSeen)) entry.lastSeen = row.last_seen;

            if (row.alliance_id != null) {
                entry.owners.push({ allianceId: row.alliance_id, tag: row.alliance_tag, planets: row.planets });
            } else {
                // No alliance joined: either genuinely unowned, or an owner we have never
                // scraped. free_planets separates the two.
                entry.unaligned += row.planets - row.free_planets;
            }
        }

        const out = systems.map(s => {
            const agg = bySystem.get(s.id) || { known: 0, free: 0, unaligned: 0, sieged: 0, owners: [], lastSeen: null };
            const owners = agg.owners.slice().sort((a, b) => b.planets - a.planets);
            return {
                id: s.id,
                name: s.name,
                x: s.x,
                y: s.y,
                known: agg.known,
                free: agg.free,
                unaligned: agg.unaligned,
                sieged: agg.sieged,
                owners,
                // Whoever holds the most planets we know about. Ties break on tag so the
                // colour of a contested system does not flicker between reloads.
                top: owners.length
                    ? owners.filter(o => o.planets === owners[0].planets).sort((a, b) => String(a.tag).localeCompare(String(b.tag)))[0].tag
                    : null,
                lastSeen: agg.lastSeen,
            };
        });

        res.json({
            success: true,
            generatedAt: new Date().toISOString(),
            ownTag,
            systems: out,
            observers,
            // Said out loud so the panel can label itself honestly instead of the reader
            // having to infer it.
            coverage: {
                systemsKnown: out.length,
                systemsScanned: out.filter(s => s.known > 0).length,
                observersPlaced: observers.length,
                membersTracked: memberIds.length,
            },
        });
    } catch (err) {
        console.error('[DB Error] Failed to build the galaxy map:', err);
        res.status(500).json({ error: 'Failed to build the galaxy map' });
    }
});

// Get Full Planets Database
router.get('/intel/planets_db', requireAuth, (req, res) => {
    try {
        const planets = systemsRepo.getPlanetsFullDb();

        res.json({ success: true, planets });
    } catch (err) {
        console.error("[DB Error] Failed to fetch full planet DB:", err);
        res.status(500).json({ error: 'Failed to fetch planets' });
    }
});

// --- OWN PLANETS (Science page's Social marker, issue #138) ---
// "Own" is resolved the way /me resolves playerId: the hub account's game name matched
// against the players table. The populations are what the hub last saw in a system scan by
// ANY member, so they can lag behind the game; updated_at travels with each row so the
// client can say how old they are. No player on record yet (fresh round, name not seen) is
// a normal answer, not an error — the client then shows nothing.
router.get('/intel/me/planets', requireAuth, (req, res) => {
    try {
        const bridge = usersRepo.getUserAllianceIdBridge(req.session.userId);
        if (!bridge) {
            return res.json({ success: false, error: 'No player on record for this account yet.' });
        }
        const planets = systemsRepo.getPlanetsByOwner(bridge.player_id);
        res.json({ success: true, playerId: bridge.player_id, planets });
    } catch (err) {
        console.error('[DB Error] Failed to fetch own planets:', err);
        res.status(500).json({ success: false, error: 'Failed to fetch planets' });
    }
});

// Get Full Fleets Database
router.get('/intel/fleets_db', requireAuth, (req, res) => {
    try {
        const fleets = fleetsRepo.getFleetsFullDb();

        res.json({ success: true, fleets });
    } catch (err) {
        console.error("[DB Error] Failed to fetch full fleet DB:", err);
        res.status(500).json({ error: 'Failed to fetch fleets' });
    }
});

// War-tool groundwork (2026-09-20): every /Ranking/StrongestFleet entry, at the planet the
// ranking page prints for it (since 2026-10-04). See fleetsRepo.getFleetLocationMatches's
// own comment for what location_status ('home' | 'parked' | 'unknown') means.
//
// transports/colony_ships and last_battle_seen come from enrichFleetMatch above — see its
// own comment. The ranking only changes once a day, so a recent battle report is a
// fresher, independent confirmation of where a fleet is.
router.get('/intel/fleet-locations', requireAuth, (req, res) => {
    try {
        const fleets = fleetsRepo.getFleetLocationMatches().map(enrichFleetMatch);
        res.json({ success: true, fleets });
    } catch (err) {
        console.error('[DB Error] Failed to fetch fleet location matches:', err);
        res.status(500).json({ error: 'Failed to fetch fleet locations' });
    }
});

// --- GET ACTIVE ALLIANCE MEMBERS (From app_users), plus friendly alliance tags ---
// `members` (hub-registered game names) is what it always was — spy.js's fallback for
// resolving a name when no alliance tag is visible in the DOM (e.g. an "Allied Transit"
// row with no [TAG] link next to it). `allied_tags` is new: the SAME own-alliance +
// admin-configured-allies definition routes.js's travel halving already uses (see
// friendly-alliance-tags.js). Real alliance members never register a hub account at all
// (confirmed live, 2026-09-11: BaldWithABeard, a RAID member with full game-synced intel
// but no app_users row) — `members` alone silently excludes them from every "is this
// player my ally" check, which is exactly what made spy.js's "Allied Siege by X" pill fall
// back to a bare "Ally" for a real ally it could plainly see. Tag-based matching, when the
// DOM row has a tag link to check, doesn't have that gap: every alliance member shares it.
router.get('/intel/members', requireAuth, (req, res) => {
    try {
        const members = usersRepo.getActiveMemberNames();
        res.json({
            success: true,
            members: members.map(m => m.game_name),
            allied_tags: [...friendlyAllianceTags()],
        });
    } catch (err) {
        console.error("[DB Error] Failed to fetch members:", err);
        res.status(500).json({ error: 'Failed to fetch members' });
    }
});

// --- GET PLAYER DETAIL WITH INTEL MAP COORDINATES ---
router.get('/intel/player/:id', requireAuth, (req, res) => {
    try {
        const playerId = req.params.id;

        const playerInfo = playersRepo.getPlayerWithPlanetCount(playerId);

        if (!playerInfo) {
            return res.json({ success: false, error: 'Player not found in database.' });
        }

        // NEW: Fetch all distinct coordinates where this player owns assets
        const systems = systemsRepo.getDistinctSystemsForPlayer(playerId);

        // --- Fetch historical logins for the Line Chart ---
        let formattedActivity = [];
        try {
            const history = playersRepo.getPlayerLoginHistory(playerId);

            // Send instants, not server-local display labels. A browser in another
            // timezone can be on a different calendar day for the very same sample.
            formattedActivity = history.map(row => ({
                date: parseTimestamp(row.timestamp)?.toISOString() || null,
                points: row.total_logins
            }));

            if (formattedActivity.length === 0) {
                 formattedActivity = [{
                    date: new Date().toISOString(),
                    points: playerInfo.logins || 0
                }];
            }
        } catch (historyErr) {
            formattedActivity = [{
                    date: new Date().toISOString(),
                points: playerInfo.logins || 0
            }];
        }

        // --- Fetch the Online Probability Heatmap ---
        let heatmap = Array(24).fill(0);
        try {
            const heatmapData = playersRepo.getPlayerLoginHeatmap(playerId);

            heatmapData.forEach(row => {
                if (row.hour !== null) {
                    heatmap[parseInt(row.hour, 10)] = row.count;
                }
            });
        } catch (err) {
            // The heatmap is optional decoration on the profile, so a failure here must
            // not fail the whole response - but it should still be visible in the log
            // rather than leaving the caller with a silently empty chart.
            console.error('[DB Error] Login heatmap unavailable:', err.message);
        }

        // --- Raw scan observations for the quiet-window analysis (issue #137) ---
        // Sent raw, in UTC, and analysed in the browser (public/js/utils/login-gaps.js),
        // because the grid is drawn in the VIEWER's local time and the server does not
        // know it. Eight days, not seven: the sample just before the window is what anchors
        // the first band inside it.
        let loginSamples = [];
        try {
            loginSamples = playersRepo.getPlayerLoginSamples(playerId, 8)
                .map(row => ({ t: row.observed_at, n: row.total_logins }));
        } catch (err) {
            console.error('[DB Error] Login samples unavailable:', err.message);
        }

        // Names this id went by in earlier rounds. A player id survives a round wipe;
        // the name does not, and people rename. Empty for anyone who has not renamed, so
        // the panel shows nothing rather than the player's own name repeated back.
        let formerNames = [];
        try {
            formerNames = previousNames(db, playerId, { currentName: playerInfo.name });
        } catch (err) {
            console.error('[DB Error] Name history unavailable:', err.message);
        }

        // Fleets card (2026-09-20, war-tool groundwork; revised same day to a 5-day
        // sighting history — see fleetsRepo.getFleetSightingHistory's own comment for what
        // 'rankings' | 'battle_report' | 'vision' each mean). Empty array when this player
        // has no sightings in the window at all — the profile injection renders that as
        // "no fleet data", not an error.
        let fleetHistory = [];
        try {
            const playerIdNum = parseInt(playerId, 10);
            fleetHistory = Number.isInteger(playerIdNum) ? fleetsRepo.getFleetSightingHistory(playerIdNum, 5) : [];
        } catch (err) {
            console.error('[DB Error] Fleets card unavailable:', err.message);
        }

        res.json({
            success: true,
            player: playerInfo,
            activity: formattedActivity,
            heatmap: heatmap,
            loginSamples,
            systems: systems, // <-- Injected payload
            formerNames,
            fleetHistory
        });

    } catch (error) {
        console.error('[API] Error fetching player intel:', error);
        res.status(500).json({ success: false, error: 'Server error' });
    }
});

// --- TRADE AGREEMENT SCHEDULER DATA ---
// Returns alliance members with parsed economic numbers + the live PP market price,
// for the client-side Trade Agreement scheduler.
router.get('/intel/trade-analysis', requireAuth, (req, res) => {
    try {
        // This inline toInt stripped every non-digit, so "1,5" read as 15 and a decimal
        // rate silently became ten times itself. Same shared parser as everywhere else.
        const toInt = parseLocaleInt;

        const rows = alliancesRepo.getTradeAnalysisRows();
        const sellable = tradeInventoryRepo.sellableByPlayerName();
        const reserved = savingsExpensesRepo.reservedByPlayerName();

        const players = rows.map(r => {
            let partners = [];
            if (r.trade_partners) {
                try {
                    const parsed = JSON.parse(r.trade_partners);
                    if (Array.isArray(parsed)) partners = parsed.map(x => String(x).toLowerCase());
                } catch (e) { /* not JSON / empty */ }
            }
            return {
                name: r.name,
                production_rate: toInt(r.production_rate),
                astro_dollars: toInt(r.astro_dollars),
                production_points: toInt(r.production_points),
                hoarded_au: Math.round(r.hoarded_au || 0),
                // What this member marked in My Savings as willing to sell at any time — the
                // Schedule counts it even with "Sell stockpiles now" off.
                sellable_au: sellable.get(r.name.toLowerCase()) || 0,
                // Their planned expenses (My Savings), held back from their side of the plan.
                reserved_au: reserved.get(r.name.toLowerCase()) || 0,
                trade_partners: partners,
                banking_rate: r.banking_rate == null ? null : Number(r.banking_rate),
                pop10: Number(r.pop10) || 0,
                trade_revenue: Number(r.trade_revenue) || 0,
                eco_bonus: Number(r.eco_bonus) || 0,
            };
        });

        const ppRow = settingsRepo.getPpPrice();
        const pp_price = ppRow ? (parseFloat(ppRow.value) || 0) : 0;

        res.json({ success: true, players, pp_price });
    } catch (err) {
        console.error('[DB Error] Failed trade analysis:', err);
        res.status(500).json({ error: 'Failed to build trade analysis' });
    }
});

// --- ALLIANCE STATS FETCH FOR THE ARCHIVE PANEL ---
router.get('/intel/alliance-stats', requireAuth, (req, res) => {
    try {
        // True Power (issue #154) is computed here, once per row, rather than in the browser:
        // the "toughest enemy" reference needs the highest level/physics in the WHOLE
        // players table and the latest observed member-sheet sciences. Both sides use
        // the same observation-selection policy; a public science ceiling is no estimate
        // of either side's physics here.
        const ceilings = playersRepo.getCombatCeilings();
        const stats = alliancesRepo.getAllianceStatsForArchive().map(r => {
            const envelope = hasCurrentIntel({
                has_intel: r.pl_has_intel,intel_updated_at: r.pl_intel_updated_at,joined: r.pl_joined,
                battle_race_not_before: r.pl_battle_race_not_before }) ? null : require('../utils/race-display').raceDisplay(r.player_id);
            const { tp, tpx, source } = truePowerForAllianceRow(r, ceilings, envelope);
            return { ...r, pl_tp: tp, pl_tpx: tpx, pl_tp_source: source };
        });
        res.json({ success: true, stats, ceilings });
    } catch (err) {
        res.status(500).json({ error: 'Failed to retrieve alliance metrics' });
    }
});

// --- BATTLE REPORTS PAGE FEED ---
// One chronological list: real battle_reports rows (always linked to their own game
// report) merged with population-drop events that have no matching report (shown
// unlinked) — see getBattleReportsFeed's own comment for the matching rules.
router.get('/intel/battle-reports-feed', requireAuth, (req, res) => {
    try {
        const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
        const feed = battleReportsRepo.getBattleReportsFeed(limit);
        res.json({ success: true, feed });
    } catch (err) {
        console.error('[DB Error] Failed to fetch battle reports feed:', err);
        res.status(500).json({ error: 'Failed to retrieve battle reports feed' });
    }
});

// --- BATTLE REPORTS PAGE SEARCH ---
// Search + sort variant of the feed above, for the panel's search box and sortable
// columns. `q` matches attacker/defender name or alliance tag, or the system name; empty
// `q` returns the same rows the plain feed would (see searchBattleReportsFeed's own
// comment). `sort` is one of occurred_at (default)/cv (total lost by both sides)/pop/
// att_cv (attacker's own committed CV — "largest attacker fleet")/def_cv (same for the
// defender); a row with no CV or population figure (a bare, unlinked population drop for
// a CV sort) always sorts last regardless of `dir`. `total` is the full match count before
// pagination, for "Showing X of Y".
router.get('/intel/battle-reports-search', requireAuth, (req, res) => {
    try {
        const { q, sort, dir } = parseBattleReportFilters(req.query);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
        const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
        const { total, rows } = battleReportsRepo.searchBattleReportsFeed({ q, sort, dir, limit, offset });
        res.json({ success: true, total, feed: rows });
    } catch (err) {
        console.error('[DB Error] Failed to search battle reports:', err);
        res.status(500).json({ error: 'Failed to search battle reports' });
    }
});

// All means every stored battle report, including reports whose location is unknown.
// Filtered means the whole matching feed, including unlinked population drops, without
// the table's pagination limit. record_type makes these two evidence sources explicit.
router.get('/intel/battle-reports-export', requireAuth, (req, res) => {
    const { scope, format } = req.query;
    if (!['all', 'filtered'].includes(scope) || !['csv', 'json'].includes(format)) {
        return res.status(400).json({ error: 'Choose an export scope (all or filtered) and format (csv or json)' });
    }
    try {
        const filters = parseBattleReportFilters(req.query);
        const exportedAt = new Date().toISOString();
        const { columns, rows } = battleReportsRepo.getBattleReportsExport({ scope, ...filters });
        const body = serializeBattleReportExport({ columns, rows, format, scope, filters, exportedAt });
        const filename = `battle-reports-${scope}-${exportedAt.replace(/[:.]/g, '-')}.${format}`;
        res.set('Cache-Control', 'private, no-store');
        res.set('Content-Disposition', `attachment; filename="${filename}"`);
        res.type(format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8');
        res.send(body);
    } catch (err) {
        console.error('[DB Error] Failed to export battle reports:', err);
        res.status(500).json({ error: 'Failed to export battle reports' });
    }
});

// --- COLONIZE LAUNCH WINDOWS (Science page: "when to launch to land after the next
// culture slot opens") ---
// Everything the client needs in one call: the caller's own launch origin (v1 — always
// home, see players.js's getPlayerLaunchOrigin) plus every plan currently sitting on a
// confirmed-empty (Free or Unknown-owner) planet. The client still does its own
// getTravelTime call per plan (that's the game's own API, not ours) and its own culture-ETA
// math (already computed for the page's timer display) to turn this into actual launch
// times — this route only resolves the two pieces that need the hub's DB.
router.get('/intel/colonize-launch-windows', requireAuth, (req, res) => {
    try {
        const bridge = usersRepo.getUserAllianceIdBridge(req.session.userId);
        if (!bridge) return res.json({ success: true, origin: null, plans: [] });
        const origin = playersRepo.getPlayerLaunchOrigin(bridge.player_id) || null;
        const plans = plansRepo.getLaunchWindowPlans(req.session.userId);
        res.json({ success: true, origin, plans });
    } catch (err) {
        console.error('[DB Error] Failed to fetch colonize launch windows:', err);
        res.status(500).json({ error: 'Failed to retrieve colonize launch windows' });
    }
});

// --- ALLIANCE RELATIONS (issue #114) ---
// Admin-configured allied/war alliance tags, so the client can inject a relationship icon
// next to every [TAG] the game itself renders (system rows, player profile, alliance page,
// etc. all link to /Game/Alliance/Profile/{id} with the tag as the link text — one generic
// DOM pass over that selector covers all of them). Any tag in neither list is neutral (no
// icon). No auth-scoping beyond requireAuth: these are alliance-wide settings, same as
// every other admin-configured Discord/battle-points setting.
router.get('/intel/alliance-relations', requireAuth, (req, res) => {
    try {
        res.json({
            success: true,
            allied: settingsRepo.getTagListSetting('alliance_relations_allied'),
            war: settingsRepo.getTagListSetting('alliance_relations_war'),
        });
    } catch (err) {
        console.error('[DB Error] Failed to fetch alliance relations:', err);
        res.status(500).json({ error: 'Failed to retrieve alliance relations' });
    }
});

// --- GET ALL ACTIVE SCANNED ALLIANCES FOR SELECTION FILTER BUTTONS ---
// id->joined map for the Ranking/EcoBonus page injection (joined-date column request).
router.get('/intel/joined-dates', requireAuth, (req, res) => {
    try {
        res.json({ success: true, players: playersRepo.getJoinedDates() });
    } catch (err) {
        console.error('[DB Error] Failed to fetch joined dates:', err);
        res.status(500).json({ error: 'Failed to retrieve joined dates' });
    }
});

// BIOLOGY THREAT MATRIX (issue #153) — same rule as the !bio Discord command: players
// whose biology (confirmed intel) or science level (proxy ceiling when biology has never
// been scraped) sits BIO_THREAT_MARGIN+ levels above the caller's own biology (the margin
// itself lives in players.js so this route and !bio can never disagree). Confirmed and
// suspected are kept separate — the Science page shows them as a red pill (real, scanned
// biology) and a yellow one (unscanned; science level is only an UPPER BOUND on what their
// biology could be, per docs/game-rules.md, so it's a maybe, not a confirmed threat).
// --- MANUAL INTEL ENTRY (2026-09-16) ---
// An ally sends a screenshot of their own intelligence report on a player we cannot see.
// This types it in. The source field is REQUIRED and not decoration: these values land in
// the same columns a real capture uses and are read by the threat matrix, the battle
// calculator and !bio, so a reader who cannot tell second-hand data from our own is the one
// failure this endpoint must not allow.
//
// Sciences are level counts and race traits are picks in the range the game actually uses;
// both are bounded here rather than trusted, because a typo in a form that feeds win-chance
// calculations is worth catching at the door.
const SCIENCE_FIELDS = ['biology', 'economy', 'energy', 'mathematics', 'physics', 'social'];
const RACE_PICK_FIELDS = ['race_growth', 'race_science', 'race_culture', 'race_production',
    'race_speed', 'race_attack', 'race_defense'];

// Trader and Start Up Lab are toggles with a FIXED point cost (docs/game-rules.md), not
// scalable traits, so the only values the game can produce are the cost or nothing. They
// are validated against exactly those two rather than a range: "race_trader: 3" is not a
// misread number, it is a number the game cannot print, and storing it would quietly break
// `race_trader > 0` for everything that asks who can accept a trade agreement for free.
const RACE_TOGGLE_COSTS = { race_trader: 6, race_sul: 1 };

function readBoundedInt(raw, min, max) {
    const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? '').trim(), 10);
    if (!Number.isInteger(n) || n < min || n > max) return null;
    return n;
}

router.post('/intel/manual', requireAuth, (req, res) => {
    const body = req.body || {};
    const playerId = readBoundedInt(body.player_id, 1, Number.MAX_SAFE_INTEGER);
    if (playerId === null) return res.status(400).json({ error: 'A player id is required' });

    const source = typeof body.source === 'string' ? body.source.trim() : '';
    if (!source) return res.status(400).json({ error: 'Say where this came from — intel with no source cannot be judged later' });
    if (source.length > 200) return res.status(400).json({ error: 'Source is too long (200 characters max)' });

    const player = playersRepo.getPlayerNameWithTag(playerId);
    if (!player) return res.status(404).json({ error: 'No such player on record' });

    const values = { id: playerId };
    for (const f of SCIENCE_FIELDS) {
        const v = readBoundedInt(body[f], 0, 99);
        if (v === null) return res.status(400).json({ error: `${f} must be a whole number between 0 and 99` });
        values[f] = v;
    }
    for (const f of RACE_PICK_FIELDS) {
        const v = readBoundedInt(body[f], -10, 10);
        if (v === null) return res.status(400).json({ error: `${f} must be a whole number between -10 and 10` });
        values[f] = v;
    }
    for (const [field, cost] of Object.entries(RACE_TOGGLE_COSTS)) {
        // Absent means not taken, exactly as a blank number box does for every other field
        // here. That matters for one specific reader: a browser tab opened before this form
        // grew the checkboxes posts without them, and it must keep being able to save the
        // rest of the intel rather than being rejected over a field it has never heard of.
        const raw = body[field];
        if (raw === undefined || raw === null || raw === '') { values[field] = 0; continue; }
        const v = readBoundedInt(raw, 0, cost);
        if (v === null || (v !== 0 && v !== cost)) {
            return res.status(400).json({ error: `${field} must be 0 or ${cost} — it is a toggle, not a scale` });
        }
        values[field] = v;
    }

    const trade = readBoundedInt(body.trade_revenue, 0, 999);
    if (trade === null) return res.status(400).json({ error: 'trade_revenue must be a whole number between 0 and 999' });
    values.trade_revenue = trade;

    // "N/A" is what the game prints when there is no artefact, so it means none, not a name.
    const artefactRaw = typeof body.artefact === 'string' ? body.artefact.trim() : '';
    values.artefact = (!artefactRaw || artefactRaw.toUpperCase() === 'N/A') ? null : artefactRaw.slice(0, 100);

    values.intel_source = source;
    values.intel_entered_by = req.session.gameName || null;

    try {
        const changed = playersRepo.saveManualIntel(values);
        if (!changed) return res.status(404).json({ error: 'No such player on record' });
        console.log(`[Intel] Manual intel recorded for ${player.name} (${playerId}) by ${values.intel_entered_by || 'unknown'} — source: ${source}`);
        res.json({ success: true, player: player.name });
    } catch (err) {
        console.error('[DB Error] Failed to save manual intel:', err);
        res.status(500).json({ error: 'Failed to save intel' });
    }
});

router.get('/intel/bio-threats', requireAuth, (req, res) => {
    try {
        const me = playersRepo.getPlayerBiologyByName((req.session.gameName || '').toLowerCase());
        if (!me) return res.json({ success: true, myBio: null, confirmed: [], suspected: [], confirmedCount: 0, suspectedCount: 0 });

        const myBio = me.biology || 0;
        // Two bars, because the two pills answer different questions (2026-09-13): red is
        // CONFIRMED biology from a real report and can wait for a decisive +6, yellow is an
        // unscanned player where science level is only the ceiling biology could be at, so
        // +4 warns while the gap is still closable.
        const confirmedThreshold = myBio + playersRepo.BIO_THREAT_MARGIN_CONFIRMED;
        const suspectedThreshold = myBio + playersRepo.BIO_THREAT_MARGIN_SUSPECTED;

        // A biology advantage on the far side of the map is a statistic, not a threat — only
        // count players whose vision actually reaches your origin. Anyone we cannot place is
        // kept and flagged rather than dropped: a threat nobody told you about is worse than
        // one you can dismiss. Counts come from the filtered lists so the pill and the modal
        // can never disagree.
        // BOTH queries run at the LOWER bar and the pill is decided afterwards. Querying
        // each at its own bar left a confirmed player between the two — above +4, below +6 —
        // in neither list: too small a gap for red, and yellow only ever looked at unscanned
        // players. Classifying after the fetch closes that, and lets someone who is merely
        // CLOSING land in yellow whatever their gap.
        const candidates = [
            ...playersRepo.getThreatPlayersByBiology(suspectedThreshold, me.id, me.alliance_id),
            ...playersRepo.getThreatPlayersByScience(suspectedThreshold, me.id, me.alliance_id),
        ];
        const { red, yellow } = splitThreats(candidates, me, {
            myBio,
            confirmedMargin: playersRepo.BIO_THREAT_MARGIN_CONFIRMED,
        });
        res.json({
            success: true,
            myBio,
            threshold: confirmedThreshold,
            confirmedThreshold,
            suspectedThreshold,
            myOriginKnown: Number.isFinite(Number(me.origin_x)) && Number.isFinite(Number(me.origin_y)),
            confirmed: red,
            suspected: yellow,
            confirmedCount: red.length,
            suspectedCount: yellow.length,
        });
    } catch (err) {
        console.error('[DB Error] Failed to fetch bio threat matrix:', err);
        res.status(500).json({ error: 'Failed to retrieve bio threats' });
    }
});

// SYSTEM VISION — who sees one system, for the three tables at the bottom of a system page.
// Computed here rather than in the page: the answer needs every player's sciences, and
// shipping the roster's intel to each system page to sort it in the browser would put the
// rule somewhere no Node test reaches. Reads only what the Galaxy and Players buttons have
// already stored — no request to the game.
//
// A system the hub cannot place answers known: false instead of three lists. Without
// coordinates every distance would be measured from nowhere, and an empty panel reading
// "nobody sees this" is worse than no panel.
router.get('/intel/system-vision/:systemId', requireAuth, (req, res) => {
    try {
        const systemId = parseSystemIdParam(req, res);
        if (systemId === null) return;

        const system = systemsRepo.getSystemCoords(systemId);
        if (!system || !isCoordinate(system.x) || !isCoordinate(system.y)) {
            return res.json({ success: true, known: false });
        }

        const result = classifySystemVision({
            system,
            players: playersRepo.getSystemVisionCandidates(),
            holdings: playersRepo.getSystemVisionHoldings(),
            friendlyTags: friendlyAllianceTags(),
        });
        res.json({ success: true, known: true, system: { id: system.id, name: system.name }, ...result });
    } catch (err) {
        console.error('[DB Error] Failed to compute system vision:', err);
        res.status(500).json({ error: 'Failed to retrieve system vision' });
    }
});

// SYSTEM CLAIMS — Galaxy Archive "Claims" layer, a negotiation record for future territory
// (which alliance a system is earmarked for, and how a shared one splits, e.g. 6/6). Open to
// any logged-in member, same as planet_plans — this is a shared negotiation board, not admin
// config, so there is no author-lock on editing or deleting someone else's row.
router.get('/intel/system-claims', requireAuth, (req, res) => {
    try {
        res.json({ success: true, claims: systemClaimsRepo.getAllClaims() });
    } catch (err) {
        console.error('[DB Error] Failed to fetch system claims:', err);
        res.status(500).json({ error: 'Failed to retrieve system claims' });
    }
});

router.post('/intel/system-claims', requireAuth, (req, res) => {
    const { system_id, alliance_tag, planet_count, note } = req.body;
    if (!system_id || !alliance_tag || !String(alliance_tag).trim()) {
        return res.status(400).json({ error: 'Missing required fields' });
    }
    const count = planet_count === '' || planet_count == null ? null : parseInt(planet_count, 10);
    if (count != null && (!Number.isFinite(count) || count < 0)) {
        return res.status(400).json({ error: 'planet_count must be a non-negative number' });
    }
    try {
        systemClaimsRepo.upsertClaim(system_id, String(alliance_tag), count, note, req.session.userId);
        res.json({ success: true });
    } catch (err) {
        console.error('[DB Error] Failed to save system claim:', err);
        res.status(500).json({ error: 'Failed to save system claim' });
    }
});

router.delete('/intel/system-claims/:systemId/:allianceTag', requireAuth, (req, res) => {
    try {
        systemClaimsRepo.deleteClaim(req.params.systemId, req.params.allianceTag);
        res.json({ success: true });
    } catch (err) {
        console.error('[DB Error] Failed to delete system claim:', err);
        res.status(500).json({ error: 'Failed to delete system claim' });
    }
});

router.get('/intel/war-room/alliances', requireAuth, (req, res) => {
    try {
        // Explicitly group by all selected non-aggregate elements to avoid engine resolution errors
        const alliances = alliancesRepo.getWarRoomAlliances();
        res.json({ success: true, alliances });
    } catch (err) {
        console.error("[DB Error] Failed to fetch active alliances for War Room:", err);
        res.status(500).json({ error: 'Failed to retrieve filter metrics' });
    }
});

// --- UNIFIED OPERATIONS TIMELINE ---
router.get('/intel/timeline', requireAuth, (req, res) => {
    try {
        const timeline = fleetsRepo.getFleetsForTimeline();

        res.json({ success: true, timeline });
    } catch (err) {
        console.error("[DB Error] Failed to generate timeline dataset:", err);
        res.status(500).json({ error: 'Failed to build timeline dataset' });
    }
});

// --- GET TAKEOVER PIPELINE STATE ---
router.get('/intel/takeover/:systemId', requireAuth, (req, res) => {
    try {
        const sysId = req.params.systemId;
        const board = systemsRepo.getTakeoverBoard(sysId);

        res.json({ success: true, board });
    } catch (err) {
        console.error("[DB Error] Failed to generate takeover context board:", err);
        res.status(500).json({ error: 'Failed to load pipeline datasets' });
    }
});

// --- UPDATE PLANET TAKEOVER NODE ---
// NOTE ON ACCESS: this board is intentionally communal - any logged-in member can
// reassign any planet, the same way the redzone planner is a shared scratchpad. It is
// a war-room whiteboard, not per-user data, so it is not restricted to the person named
// in assigned_name. What is fixed here is the reporting: failures used to be returned as
// an opaque message and never logged.
router.post('/intel/takeover', requireAuth, (req, res) => {
    const { system_id, planet_index, assigned_name, pipeline_status, target_arrival_time } = req.body;
    if (!Number.isInteger(Number(system_id)) || !Number.isInteger(Number(planet_index))) {
        return res.status(400).json({ error: 'system_id and planet_index must be integers' });
    }

    try {
        systemsRepo.upsertTakeover(system_id, planet_index, assigned_name || null, pipeline_status || null, target_arrival_time || null);

        res.json({ success: true });
    } catch (err) {
        console.error('[DB Error] Failed to update takeover node:', err);
        res.status(500).json({ error: 'Failed to update the takeover board' });
    }
});

// --- SLEEP MAP: the whole roster's hour-of-day activity, and when to make a fleet land ---
//
// The profile card already answers "is THIS player away right now" from the scan-counter
// samples (public/js/utils/login-gaps.js). What nobody could ask was the comparative
// question — of everyone I could hit, who is least likely to be at the keyboard, and at
// what hour — because that needs every player's samples reclassified at once, and because
// the proof rule the card uses returns nothing for most people (one login at 04:00 in two
// weeks disqualifies 04:00). src/utils/sleep-map.js keeps the evidence rule and counts the
// days instead of requiring all of them; its own comment has the reasoning.
//
// `travel` (hours, fractional welcome — paste it from the travel calculator) turns the
// profile into launch times: the hub knew when a target was away and knew how long a fleet
// takes, and never multiplied the two. Arrival is what has to land in the quiet hours.
//
// Hours in the response are UTC hours of the day; every proposed time is an epoch ms, so
// the browser renders them in the viewer's own zone.
const sleepMap = require('../utils/sleep-map');

const SLEEP_MAP_SAMPLES_SQL = `
    SELECT player_id, observed_at, total_logins
    FROM player_login_samples
    WHERE observed_at >= datetime('now', ?)
    ORDER BY player_id, observed_at
`;

router.get('/intel/sleep-map', requireAuth, (req, res) => {
    const days = Math.min(30, Math.max(1, parseInt(req.query.days, 10) || 14));
    const minSamples = Math.max(2, parseInt(req.query.minSamples, 10) || 20);
    const travelRaw = req.query.travel === undefined || req.query.travel === '' ? null : Number(req.query.travel);
    const travelHours = Number.isFinite(travelRaw) && travelRaw >= 0 ? travelRaw : null;

    try {
        const now = Date.now();
        const roster = new Map();
        for (const row of db.prepare(`
            SELECT p.id, p.name, p.alliance_id, p.country, p.points, p.level,
                   p.is_active_player, p.resigned_at, a.tag
            FROM players p LEFT JOIN alliances a ON a.id = p.alliance_id
        `).iterate()) {
            roster.set(row.id, row);
        }

        // Streamed and grouped as it arrives: two weeks of samples for the whole galaxy is
        // a six-figure row count, and there is no reason for all of it to be resident.
        const out = [];
        let current = null, currentSamples = [];
        const flush = () => {
            if (!current || currentSamples.length < minSamples) return;
            const a = sleepMap.analysePlayer(currentSamples, { now, days, travelHours });
            out.push({
                id: current.id,
                name: current.name,
                tag: current.tag || null,
                alliance_id: current.alliance_id || null,
                country: current.country || null,
                points: current.points || 0,
                level: current.level || 0,
                is_active_player: current.is_active_player,
                resigned: !!current.resigned_at,
                sampleCount: a.sampleCount,
                coverage: Math.round(a.coverage * 1000) / 1000,
                scores: a.hours.map(h => Math.round(h.sleepScore * 1000) / 1000),
                observed: a.hours.map(h => h.observedDays),
                active: a.hours.map(h => h.activeDays),
                trough: a.trough,
                currentScore: Math.round(a.currentHour.sleepScore * 1000) / 1000,
                quietForHours: a.quietSince ? Math.round(a.quietSince.confirmedQuietMs / 360000) / 10 : null,
                launchWindows: a.launchWindows,
            });
        };

        for (const row of db.prepare(SLEEP_MAP_SAMPLES_SQL).iterate(`-${days} days`)) {
            if (!current || current.id !== row.player_id) {
                flush();
                current = roster.get(row.player_id) || { id: row.player_id, name: `#${row.player_id}` };
                currentSamples = [];
            }
            currentSamples.push({ t: row.observed_at, n: row.total_logins });
        }
        flush();

        // Quietest right now first: the panel's default question is "who can I hit today".
        out.sort((a, b) => b.currentScore - a.currentScore || b.points - a.points);

        res.json({
            success: true,
            generatedAt: now,
            days,
            travelHours,
            nowHourUtc: new Date(now).getUTCHours(),
            players: out,
        });
    } catch (err) {
        console.error('[API] Sleep map failed:', err);
        res.status(500).json({ success: false, error: 'Server error' });
    }
});

// --- GALAXY DASHBOARD ---
// Galaxy-wide standings, war tempo and leaderboards, read from
// what is already on disk (src/utils/galaxy-stats.js). No game request is made here.
const { computeGalaxyStats } = require('../utils/galaxy-stats');

router.get('/intel/galaxy-stats', requireAuth, (req, res) => {
    try {
        const stats = computeGalaxyStats(db, { now: Date.now() });
        res.json({
            success: true,
            ...stats,
            ownTags: [...ownAllianceTags()],
            friendlyTags: [...friendlyAllianceTags()],
        });
    } catch (err) {
        console.error('[API] Galaxy stats failed:', err);
        res.status(500).json({ success: false, error: 'Server error' });
    }
});

module.exports = router;
