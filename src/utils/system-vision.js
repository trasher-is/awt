// Who sees ONE system, sorted by how sure we are.
//
// The system page shows three tables (issue: "how many players see this system"):
//
//   confirmed  foreign players whose RECORDED biology reaches the system
//   possible   foreign players who reach it only by a science ceiling or a safe assumption
//   friendly   our own alliance and the admin-configured allies who reach it
//
// !vision answers the same question for one alliance, and the Biology threat pills answer it
// for one viewer's origin. Neither can be reused as a query: the threat lists are capped at
// 25 rows, are relative to the viewer's biology and leave the viewer's alliance out. The RULE
// is reused, though — nothing below says how far a biology level sees, where an origin comes
// from, or what makes intel current. Those live in vision-model.js, threat-vision.js,
// battle-model.js and intel-freshness.js, and this module only decides which table a player
// belongs in.
//
// WHICH WAY UNCERTAINTY FAILS depends on the table. For a foreign player it fails toward
// warning: a science level is the ceiling biology could be at, and when the game never told
// us their origin, the nearest system they hold is assumed. For a friendly player it fails
// the other way, because a green row that is only a precaution would overstate our own
// coverage — the nearest-holding assumption is not used there.
//
// Red never guesses the radius. A player is "confirmed" only on a recorded biology reading;
// whatever reaches by a ceiling alone is "possible".

const { systemDistance, bioNeededFor, isCoordinate, WHOLE_MAP_BIOLOGY } = require('../../public/js/utils/vision-model.js');
const { hasCurrentIntel } = require('../../public/js/utils/battle-model.js');
const { scienceLag } = require('../../public/js/utils/intel-freshness.js');
const { parseTimestamp } = require('../../public/js/utils/sqlite-time.js');
const { resolveThreatOrigin, SOURCE_GAME, SOURCE_ESTIMATED } = require('./threat-vision');

// A resigned account sees nothing, and with a high science level it would otherwise sit in
// the yellow table of every system. Two signals, because neither is enough alone:
//
//   joined = 'N/A'  the game's own marker, and the only one an account carries once the
//                   per-player API call has stopped answering for it
//   resigned_at     written by that API call — and by nothing else. No restart path clears
//                   it, so it can outlive the resignation it records.
//
// That second point decides which way this fails. An account that resigned and came back
// has a Joined date AFTER the stamp, and it is a live watcher again: trusting the stamp
// there would silently drop a real player from the tables, which is the one mistake this
// panel must not make. With no later Joined date to contradict it, the stamp stands.
function hasResigned(row) {
    if (row.joined === 'N/A') return true;
    if (!row.resigned_at) return false;
    const resigned = parseTimestamp(row.resigned_at);
    const joined = parseTimestamp(row.joined);
    return !(resigned && joined && joined.getTime() > resigned.getTime());
}

const positive = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
};

// A member's own Science page read is a biology reading even when nobody holds intel on
// them, which is the normal state of a member's players row. It is still tied to one life
// of the account: a read from before a restart says nothing about the new one, and
// hasCurrentIntel already knows where that boundary is.
function ownReadBiology(row) {
    const bio = positive(row.own_biology);
    if (!bio) return 0;
    const current = hasCurrentIntel({
        has_intel: 1, joined: row.joined, battle_race_not_before: row.battle_race_not_before,
        intel_updated_at: row.own_biology_at,
    });
    return current ? bio : 0;
}

// The radius, and whether it is a reading or a ceiling.
//
// has_intel alone is not enough to trust `biology`: the flag is cleared after a confirmed
// restart WITHOUT clearing the column, and it can still be set on a row whose report
// predates the restart. So a biology counts only under hasCurrentIntel, and a leftover
// number on any other row is ignored in favour of the science level.
function radiusOf(row, friendly) {
    const intelBio = hasCurrentIntel(row) ? positive(row.biology) : 0;
    const confirmed = Math.max(intelBio, friendly ? ownReadBiology(row) : 0);
    const science = positive(row.science_level);
    // Biology does not go down within one life of an account, so an outdated report whose
    // recorded biology reaches still reaches. Only when it falls short does the ceiling —
    // the science level, the highest biology could now be at — take over.
    const outdated = intelBio > 0 && positive(scienceLag(row)) > 0;
    const ceiling = confirmed === 0 ? science : (outdated ? Math.max(science, confirmed) : 0);
    return { confirmed, ceiling, outdated };
}

function groupHoldings(holdings) {
    const byPlayer = new Map();
    for (const h of Array.isArray(holdings) ? holdings : []) {
        if (!h || !isCoordinate(h.x) || !isCoordinate(h.y)) continue;
        if (!byPlayer.has(h.player_id)) byPlayer.set(h.player_id, []);
        byPlayer.get(h.player_id).push(h);
    }
    return byPlayer;
}

// Where their vision could be measured from, as the biology each place would need.
//   game     the origin the game itself reported — certain
//   likely   the estimated origin, when the game gave none
//   nearest  the closest system they hold, also only when the game gave none
function placesOf(row, system, held) {
    const need = (x, y) => bioNeededFor(systemDistance(Number(x), Number(y), Number(system.x), Number(system.y)));
    const origin = resolveThreatOrigin(row);
    const places = { game: null, likely: null, nearest: null, nearestSystem: null };
    if (origin.source === SOURCE_GAME) {
        places.game = need(origin.x, origin.y);
        return places;
    }
    if (origin.source === SOURCE_ESTIMATED) places.likely = need(origin.x, origin.y);
    for (const h of held || []) {
        const needed = need(h.x, h.y);
        if (places.nearest === null || needed < places.nearest) {
            places.nearest = needed;
            places.nearestSystem = { id: h.id, name: h.name ?? null };
        }
    }
    return places;
}

function buildRow(row, { bio, ceiling, needed, note, recordedBio = null, noteSystem = null }) {
    const wholeMap = bio >= WHOLE_MAP_BIOLOGY;
    return {
        player_id: row.player_id,
        name: row.name,
        ally_tag: row.ally_tag ?? null,
        bio,
        ceiling,
        recordedBio,
        needed,
        wholeMap,
        note,
        noteSystem,
        intel_updated_at: row.intel_updated_at ?? null,
        // Unplaced rows only exist at the whole-map level, so that level is what they clear.
        margin: bio - (needed === null ? WHOLE_MAP_BIOLOGY : needed),
    };
}

const reaches = (radius, needed) => needed !== null && radius >= needed;

function classifyFriendly(row, radius, places) {
    // The game origin, else the likely one. Never the nearest holding (see the header).
    const needed = places.game !== null ? places.game : places.likely;
    const estimated = places.game === null && places.likely !== null;

    if (radius.confirmed >= WHOLE_MAP_BIOLOGY || reaches(radius.confirmed, needed)) {
        const byDistance = reaches(radius.confirmed, needed);
        return { list: 'friendly', row: buildRow(row, {
            bio: radius.confirmed, ceiling: false, needed,
            note: byDistance && estimated ? 'origin-estimated' : null,
        }) };
    }
    if (radius.ceiling >= WHOLE_MAP_BIOLOGY || reaches(radius.ceiling, needed)) {
        return { list: 'friendly', row: buildRow(row, { bio: radius.ceiling, ceiling: true, needed, note: 'by-science' }) };
    }
    return { list: null, unplaced: needed === null || (radius.confirmed === 0 && radius.ceiling === 0) };
}

function classifyForeign(row, radius, places) {
    const placed = places.game !== null || places.likely !== null || places.nearest !== null;
    // The place a ceiling is tested against: any of the three, closest first. A ceiling is
    // already a "may", so it takes the safe assumption along with the likely one.
    const closest = [places.game, places.likely, places.nearest].filter(n => n !== null).sort((a, b) => a - b)[0] ?? null;

    if (radius.confirmed > 0) {
        const bio = radius.confirmed;
        if (bio >= WHOLE_MAP_BIOLOGY) {
            return { list: 'confirmed', row: buildRow(row, { bio, ceiling: false, needed: closest, note: 'whole-map' }) };
        }
        if (reaches(bio, places.game)) {
            return { list: 'confirmed', row: buildRow(row, { bio, ceiling: false, needed: places.game, note: null }) };
        }
        if (reaches(bio, places.likely)) {
            return { list: 'confirmed', row: buildRow(row, { bio, ceiling: false, needed: places.likely, note: 'origin-estimated' }) };
        }
        if (reaches(bio, places.nearest)) {
            return { list: 'possible', row: buildRow(row, {
                bio, ceiling: false, needed: places.nearest, note: 'nearest-holding', noteSystem: places.nearestSystem,
            }) };
        }
        if (radius.outdated && (radius.ceiling >= WHOLE_MAP_BIOLOGY || reaches(radius.ceiling, closest))) {
            return { list: 'possible', row: buildRow(row, {
                bio: radius.ceiling, ceiling: true, needed: closest, note: 'intel-outdated', recordedBio: bio,
            }) };
        }
        return { list: null, unplaced: !placed };
    }

    if (radius.ceiling > 0) {
        if (radius.ceiling >= WHOLE_MAP_BIOLOGY) {
            return { list: 'possible', row: buildRow(row, { bio: radius.ceiling, ceiling: true, needed: closest, note: 'may-whole-map' }) };
        }
        if (reaches(radius.ceiling, closest)) {
            return { list: 'possible', row: buildRow(row, { bio: radius.ceiling, ceiling: true, needed: closest, note: 'never-scanned' }) };
        }
        return { list: null, unplaced: !placed };
    }

    // Neither a biology nor a science level: nothing to compare a distance with.
    return { list: null, unplaced: true };
}

const byMarginThenName = (a, b) => (b.margin - a.margin) || String(a.name || '').localeCompare(String(b.name || ''));

/**
 * @param {object} input
 * @param {{id:number, x:number, y:number}} input.system  the system being viewed
 * @param {Array<object>} input.players   rows as playersRepo.getSystemVisionCandidates() returns them
 * @param {Array<object>} input.holdings  rows as playersRepo.getSystemVisionHoldings() returns them
 * @param {Set<string>} input.friendlyTags  upper-case alliance tags
 * @returns {{confirmed:Array, possible:Array, friendly:Array, unplaced:number}}
 *   unplaced  players we could not judge: below the whole-map level with nowhere to measure
 *             from, or with no radius at all. Counted so the panel can say a gap exists.
 */
function classifySystemVision({ system, players, holdings, friendlyTags } = {}) {
    const out = { confirmed: [], possible: [], friendly: [], unplaced: 0 };
    if (!system || !isCoordinate(system.x) || !isCoordinate(system.y)) return out;

    const tags = friendlyTags instanceof Set ? friendlyTags : new Set();
    const held = groupHoldings(holdings);

    for (const row of Array.isArray(players) ? players : []) {
        if (!row || hasResigned(row)) continue;
        const friendly = !!row.ally_tag && tags.has(String(row.ally_tag).toUpperCase());
        const radius = radiusOf(row, friendly);
        const places = placesOf(row, system, friendly ? null : held.get(row.player_id));
        const verdict = friendly ? classifyFriendly(row, radius, places) : classifyForeign(row, radius, places);
        if (verdict.list) out[verdict.list].push(verdict.row);
        else if (verdict.unplaced) out.unplaced++;
    }

    out.confirmed.sort(byMarginThenName);
    out.possible.sort(byMarginThenName);
    out.friendly.sort(byMarginThenName);
    return out;
}

module.exports = { classifySystemVision };
