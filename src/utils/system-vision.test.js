// Who sees one system, and how sure we are (system page vision tables).
//
// One case per numbered row of the table in
// docs/superpowers/specs/2026-12-14-system-vision-tables-design.md, then the inputs that
// table does not name but a real roster contains: a restarted account, intel without a
// biology reading, a member known only from their own Science page, missing coordinates.
//
// Every name here is invented.
//
// Run with: node src/utils/system-vision.test.js

const { classifySystemVision } = require('./system-vision');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
    if (cond) { pass++; console.log(`  ✅ ${name}`); }
    else { fail++; console.log(`  ❌ ${name}${detail !== undefined ? '  -> ' + JSON.stringify(detail) : ''}`); }
};

console.log('system-vision.test.js');

const SYSTEM = { id: 1, x: 0, y: 0 };
const FRIENDLY = new Set(['SYNT']);
const INTEL_AT = '2026-12-10 12:00:00';

let nextId = 100;
// A foreign player with current intel unless a field says otherwise. `at` places the game
// origin that many squares east of the target; `likely` places only the estimated origin.
function player(name, fields = {}) {
    const { at, likely, ...rest } = fields;
    const id = nextId++;
    const row = {
        player_id: id, name, ally_tag: 'RUST',
        biology: 0, economy: 0, energy: 0, mathematics: 0, physics: 0, social: 0, science_level: 0,
        has_intel: 0, intel_updated_at: null, joined: null, battle_race_not_before: null, resigned_at: null,
        origin_system: null, origin_x: null, origin_y: null,
        est_origin_system: null, est_origin_x: null, est_origin_y: null,
        own_biology: null, own_biology_at: null,
    };
    if (at !== undefined) Object.assign(row, { origin_system: 500 + id, origin_x: at, origin_y: 0 });
    if (likely !== undefined) Object.assign(row, { est_origin_system: 700 + id, est_origin_x: likely, est_origin_y: 0 });
    return Object.assign(row, rest);
}
// Current intel with every science at the biology level, so nothing looks outdated.
function scanned(bio, extra = {}) {
    return { has_intel: 1, intel_updated_at: INTEL_AT, biology: bio, economy: bio, energy: bio,
        mathematics: bio, physics: bio, social: bio, science_level: bio, ...extra };
}
const holding = (p, x, name = 'Holding') => ({ player_id: p.player_id, id: 900 + p.player_id, name, x, y: 0 });

function run(players, holdings = []) {
    return classifySystemVision({ system: SYSTEM, players, holdings, friendlyTags: FRIENDLY });
}
// Where one player landed: { list, row }, or { list: null }.
function where(result, p) {
    for (const list of ['confirmed', 'possible', 'friendly']) {
        const row = result[list].find(r => r.player_id === p.player_id);
        if (row) return { list, row };
    }
    return { list: null, row: null };
}

console.log('\n── Friendly ' + '─'.repeat(64));
{
    const sure = player('SynthMember1', { ally_tag: 'SYNT', at: 10, ...scanned(12) });
    const byScience = player('SynthMember2', { ally_tag: 'SYNT', at: 10, science_level: 12 });
    const far = player('SynthMember3', { ally_tag: 'SYNT', at: 40, ...scanned(12) });
    const wholeMap = player('SynthMember4', { ally_tag: 'SYNT', ...scanned(25) });
    const r = run([sure, byScience, far, wholeMap]);

    ok('row 1: a member whose recorded biology reaches is green, with no note',
        where(r, sure).list === 'friendly' && where(r, sure).row.note === null && where(r, sure).row.ceiling === false, where(r, sure));
    ok('row 2: a member who reaches only by science level is green, and says so',
        where(r, byScience).list === 'friendly' && where(r, byScience).row.note === 'by-science' && where(r, byScience).row.ceiling === true, where(r, byScience));
    ok('row 10: a member out of range is not listed', where(r, far).list === null, where(r, far));
    ok('row 1: a member at biology 25 is green even with no origin on record',
        where(r, wholeMap).list === 'friendly' && where(r, wholeMap).row.wholeMap === true, where(r, wholeMap));
}
{
    const member = player('SynthMember5', { ally_tag: 'SYNT', science_level: 12 });
    const r = run([member], [holding(member, 3)]);
    ok('the nearest holding is never used for a member — green must not be a precaution',
        where(r, member).list === null && r.unplaced === 1, { where: where(r, member), unplaced: r.unplaced });
}
{
    const member = player('SynthMember6', { ally_tag: 'SYNT', at: 12, science_level: 20, own_biology: 14, own_biology_at: '2026-12-12T08:00:00.000Z' });
    const short = player('SynthMember7', { ally_tag: 'SYNT', at: 12, science_level: 20, own_biology: 8, own_biology_at: '2026-12-12T08:00:00.000Z' });
    const r = run([member, short]);
    ok('a member\'s own Science page read is a confirmed biology',
        where(r, member).list === 'friendly' && where(r, member).row.ceiling === false && where(r, member).row.bio === 14, where(r, member));
    ok('and it replaces the science ceiling, so a real reading that falls short is not green',
        where(r, short).list === null, where(r, short));
}
{
    const stale = player('SynthMember8', { ally_tag: 'SYNT', at: 12, science_level: 3, joined: '2026-12-05',
        own_biology: 14, own_biology_at: '2026-11-01T08:00:00.000Z' });
    const r = run([stale]);
    ok('a Science page read from before the account restarted is ignored', where(r, stale).list === null, where(r, stale));
}
{
    const lower = player('SynthMember9', { ally_tag: 'synt', at: 3, ...scanned(5) });
    const none = player('SynthLoner1', { ally_tag: null, at: 3, ...scanned(5) });
    const r = run([lower, none]);
    ok('a tag in lower case still matches the friendly list', where(r, lower).list === 'friendly', where(r, lower));
    ok('a player with no alliance is foreign', where(r, none).list === 'confirmed', where(r, none));
}

console.log('\n── Foreign, biology on record ' + '─'.repeat(46));
{
    const wholeMap = player('SynthRival1', { ...scanned(25) });
    const game = player('SynthRival2', { at: 10, ...scanned(12) });
    const likely = player('SynthRival3', { likely: 10, ...scanned(12) });
    const nearest = player('SynthRival4', { likely: 40, ...scanned(12) });
    const far = player('SynthRival5', { at: 40, ...scanned(12) });
    const r = run([wholeMap, game, likely, nearest, far], [holding(nearest, 3, 'Outpost')]);

    ok('row 3: biology 25 is red with no origin at all, and says "whole map"',
        where(r, wholeMap).list === 'confirmed' && where(r, wholeMap).row.note === 'whole-map' && where(r, wholeMap).row.needed === null, where(r, wholeMap));
    ok('row 4: reaching from the game origin is red, with no note',
        where(r, game).list === 'confirmed' && where(r, game).row.note === null && where(r, game).row.needed === 10, where(r, game));
    ok('row 5: reaching from the likely origin is red, marked as estimated',
        where(r, likely).list === 'confirmed' && where(r, likely).row.note === 'origin-estimated', where(r, likely));
    ok('row 6: reaching only from the nearest holding is yellow, naming that system',
        where(r, nearest).list === 'possible' && where(r, nearest).row.note === 'nearest-holding'
        && where(r, nearest).row.noteSystem && where(r, nearest).row.noteSystem.name === 'Outpost', where(r, nearest));
    ok('row 10: a known origin out of range is not listed', where(r, far).list === null, where(r, far));
}
{
    const known = player('SynthRival6', { at: 40, ...scanned(12) });
    const r = run([known], [holding(known, 2)]);
    ok('a game origin is certain: a nearby holding does not override it', where(r, known).list === null, where(r, known));
}

console.log('\n── Foreign, outdated intel ' + '─'.repeat(49));
{
    const behind = player('SynthRival7', { at: 10, ...scanned(8, { science_level: 15 }) });
    const stillReaches = player('SynthRival8', { at: 10, ...scanned(12, { science_level: 15 }) });
    const behindFar = player('SynthRival9', { at: 40, ...scanned(8, { science_level: 15 }) });
    const behindWhole = player('SynthRival10', { at: 40, ...scanned(8, { science_level: 26 }) });
    const r = run([behind, stillReaches, behindFar, behindWhole]);

    ok('row 7: recorded biology falls short, the science level reaches — yellow, outdated',
        where(r, behind).list === 'possible' && where(r, behind).row.note === 'intel-outdated'
        && where(r, behind).row.ceiling === true && where(r, behind).row.bio === 15 && where(r, behind).row.recordedBio === 8, where(r, behind));
    ok('an outdated report whose recorded biology still reaches stays red — biology does not go down',
        where(r, stillReaches).list === 'confirmed' && where(r, stillReaches).row.bio === 12, where(r, stillReaches));
    ok('outdated and out of range even by the ceiling is not listed', where(r, behindFar).list === null, where(r, behindFar));
    ok('row 7: an outdated report under a science level of 25+ is yellow wherever they sit',
        where(r, behindWhole).list === 'possible' && where(r, behindWhole).row.note === 'intel-outdated' && where(r, behindWhole).row.wholeMap === true, where(r, behindWhole));
}

console.log('\n── Foreign, never scanned ' + '─'.repeat(50));
{
    const wholeMap = player('SynthRival11', { science_level: 27 });
    const game = player('SynthRival12', { at: 10, science_level: 12 });
    const likely = player('SynthRival13', { likely: 10, science_level: 12 });
    const nearest = player('SynthRival14', { likely: 40, science_level: 12 });
    const far = player('SynthRival15', { at: 40, science_level: 12 });
    const onTheSpot = player('SynthRival16', { likely: 40, science_level: 1 });
    const r = run([wholeMap, game, likely, nearest, far, onTheSpot], [holding(nearest, 3), holding(onTheSpot, 0)]);

    ok('row 8: a science level of 25+ is yellow with no origin at all',
        where(r, wholeMap).list === 'possible' && where(r, wholeMap).row.note === 'may-whole-map' && where(r, wholeMap).row.ceiling === true, where(r, wholeMap));
    ok('row 9: the ceiling reaches from the game origin — yellow, never scanned',
        where(r, game).list === 'possible' && where(r, game).row.note === 'never-scanned', where(r, game));
    ok('row 9: the ceiling reaches from the likely origin', where(r, likely).list === 'possible', where(r, likely));
    ok('row 9: the ceiling reaches from the nearest holding', where(r, nearest).list === 'possible' && where(r, nearest).row.needed === 3, where(r, nearest));
    ok('row 10: the ceiling does not reach — not listed', where(r, far).list === null, where(r, far));
    ok('a planet in the viewed system itself is distance 0: science level 1 is enough', where(r, onTheSpot).list === 'possible', where(r, onTheSpot));
}

console.log('\n── What the flag alone must not decide ' + '─'.repeat(37));
{
    const leftover = player('SynthRival17', { at: 10, has_intel: 0, biology: 30, science_level: 4 });
    const restarted = player('SynthRival18', { at: 10, ...scanned(30, { science_level: 4 }), joined: '2026-12-01', intel_updated_at: '2026-11-01 00:00:00' });
    const noBio = player('SynthRival19', { at: 10, has_intel: 1, intel_updated_at: INTEL_AT, biology: 0, science_level: 12 });
    const r = run([leftover, restarted, noBio]);

    ok('biology left on a row without intel belongs to a previous life: science level 4 does not reach 10',
        where(r, leftover).list === null, where(r, leftover));
    ok('intel recorded before the account restarted is not current, whatever has_intel says',
        where(r, restarted).list === null, where(r, restarted));
    ok('intel without a biology reading is treated as never scanned, not dropped',
        where(r, noBio).list === 'possible' && where(r, noBio).row.note === 'never-scanned', where(r, noBio));
}

console.log('\n── Resigned accounts ' + '─'.repeat(55));
{
    const naOnly = player('SynthGone1', { science_level: 30, joined: 'N/A' });
    const stamped = player('SynthGone2', { science_level: 30, joined: '2026-10-01', resigned_at: '2026-12-01T00:00:00Z' });
    const stampedNoJoined = player('SynthGone3', { science_level: 30, resigned_at: '2026-12-01 00:00:00' });
    const cameBack = player('SynthBack1', { science_level: 30, joined: '2026-12-05', resigned_at: '2026-12-01T00:00:00Z' });
    const r = run([naOnly, stamped, stampedNoJoined, cameBack]);

    ok('joined = N/A is the game saying the account resigned: not listed', where(r, naOnly).list === null, where(r, naOnly));
    ok('resigned_at after the Joined date: not listed', where(r, stamped).list === null, where(r, stamped));
    ok('resigned_at with no Joined date to weigh it against: not listed', where(r, stampedNoJoined).list === null, where(r, stampedNoJoined));
    ok('a Joined date AFTER resigned_at is a new life — a watcher must not be hidden by a stale stamp',
        where(r, cameBack).list === 'possible', where(r, cameBack));
    ok('resigned accounts are not counted as unplaced either: they are not a gap', r.unplaced === 0, r.unplaced);
}

console.log('\n── Players we cannot judge ' + '─'.repeat(49));
{
    const nullCoords = player('SynthRival20', { origin_system: 77, origin_x: null, origin_y: null, ...scanned(5) });
    const emptyCoords = player('SynthRival21', { origin_system: 78, origin_x: '', origin_y: '', science_level: 5 });
    const nothing = player('SynthRival22', { at: 1 });
    const r = run([nullCoords, emptyCoords, nothing]);

    ok('row 11: null coordinates are a gap, never a player sitting at 0,0', where(r, nullCoords).list === null, where(r, nullCoords));
    ok('row 11: empty-string coordinates likewise', where(r, emptyCoords).list === null, where(r, emptyCoords));
    ok('a player with neither biology nor science level is listed nowhere', where(r, nothing).list === null, where(r, nothing));
    ok('all three are counted, so the panel can say something is missing', r.unplaced === 3, r.unplaced);
}
{
    const placed = player('SynthRival23', { at: 40, ...scanned(5) });
    ok('a placed player who simply does not reach is NOT counted as unplaced', run([placed]).unplaced === 0);
}

console.log('\n── Order and shape ' + '─'.repeat(57));
{
    const tight = player('SynthRivalB', { at: 10, ...scanned(12) });
    const roomy = player('SynthRivalC', { at: 10, ...scanned(15) });
    const alsoTight = player('SynthRivalA', { at: 10, ...scanned(12) });
    const r = run([tight, roomy, alsoTight]);
    ok('most comfortable margin first, then by name',
        r.confirmed.map(x => x.name).join(',') === 'SynthRivalC,SynthRivalA,SynthRivalB', r.confirmed.map(x => [x.name, x.margin]));
    ok('margin is biology minus what the distance needs', r.confirmed[0].margin === 5 && r.confirmed[1].margin === 2, r.confirmed.map(x => x.margin));
    ok('the intel time travels with the row, for the age column', r.confirmed[0].intel_updated_at === INTEL_AT, r.confirmed[0]);
}
{
    const r = classifySystemVision({ system: SYSTEM, players: null, holdings: null, friendlyTags: null });
    ok('empty inputs give empty lists, not an exception',
        r.confirmed.length === 0 && r.possible.length === 0 && r.friendly.length === 0 && r.unplaced === 0, r);
}

console.log('\n' + '─'.repeat(75));
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
