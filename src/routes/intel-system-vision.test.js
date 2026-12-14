// GET /hub-api/intel/system-vision/:systemId — who sees one system, in three lists.
//
// The classification itself is covered row by row in src/utils/system-vision.test.js. This
// suite is about what only the route and its two queries can get wrong: who is left out
// before classifying, where the estimated origin comes from, what counts as friendly, and
// that one member's unreadable Science row cannot take the whole panel down.
//
// Every name here is invented.
//
// Run with: node src/routes/intel-system-vision.test.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmpDb = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'awt-intel-system-vision-test-')), 'test.db');
process.env.AWT_DB_PATH = tmpDb;
delete process.env.DISCORD_TOKEN;

const express = require('express');
const db = require('../database');
const intelRouter = require('./intel');

let failed = 0;
function ok(desc, cond, detail) {
    if (cond) { console.log(`  ok - ${desc}`); }
    else { failed++; console.error(`  NOT OK - ${desc}${detail !== undefined ? '  -> ' + JSON.stringify(detail) : ''}`); }
}

console.log('intel-system-vision.test.js');

const app = express();
app.use(express.json());
app.use((req, res, next) => { req.session = { userId: 1, gameName: 'SynthMember1' }; next(); });
app.use('/hub-api', intelRouter);

function getJson(server, urlPath) {
    const { port } = server.address();
    return new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: urlPath }, (res) => {
            let raw = '';
            res.on('data', (chunk) => { raw += chunk; });
            res.on('end', () => {
                let parsed = null;
                try { parsed = JSON.parse(raw); } catch (_) { /* leave null */ }
                resolve({ status: res.statusCode, body: parsed });
            });
        }).on('error', reject);
    });
}

// ── The map: the viewed system at 0,0 and a few others along the x axis ─────────────────
const system = db.prepare(`INSERT INTO systems (id, name, x, y) VALUES (?, ?, ?, ?)`);
system.run(1, 'Target', 0, 0);
system.run(2, 'Near', 3, 0);
system.run(3, 'Mid', 10, 0);
system.run(4, 'Far', 40, 0);
system.run(5, 'Uncharted', null, null);

db.prepare(`INSERT INTO alliances (id, name, tag) VALUES (1, 'Synthetic Vanguard', 'SYNT')`).run();
db.prepare(`INSERT INTO alliances (id, name, tag) VALUES (2, 'Rust Hegemony', 'RUST')`).run();
db.prepare(`INSERT INTO alliances (id, name, tag) VALUES (3, 'Echo Compact', 'ECHO')`).run();
// The admin-configured allied list: ECHO counts as friendly, RUST does not.
db.prepare(`INSERT INTO app_settings (key, value) VALUES ('alliance_relations_allied', 'echo')`).run();

const INTEL_AT = '2026-12-10 12:00:00';
function player(id, name, allianceId, fields = {}) {
    const row = { id, name, alliance_id: allianceId, ...fields };
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO players (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(row);
}
const scanned = (bio) => ({ has_intel: 1, intel_updated_at: INTEL_AT, biology: bio, economy: bio, energy: bio,
    mathematics: bio, physics: bio, social: bio, science_level: bio });
const planet = db.prepare(`INSERT INTO planets (game_planet_id, system_id, planet_index, owner_id, population) VALUES (?, ?, ?, ?, ?)`);

// Friendly. The own tag is derived from alliance_member_stats, as everywhere else in the hub.
player(10, 'SynthMember1', 1, { origin_system: 3, science_level: 20 });
db.prepare(`INSERT INTO alliance_member_stats (player_id) VALUES (10)`).run();
db.prepare(`INSERT INTO science_research (player_id, observed_at, levels_json, queue_json) VALUES (10, ?, ?, '[]')`)
    .run('2026-12-12T08:00:00.000Z', JSON.stringify({ Biology: 14, Energy: 20 }));
// A member whose Science row cannot be parsed. Reaches by science level alone.
player(11, 'SynthMember2', 1, { origin_system: 3, science_level: 12 });
db.prepare(`INSERT INTO science_research (player_id, observed_at, levels_json, queue_json) VALUES (11, ?, '{not json', '[]')`)
    .run('2026-12-12T08:00:00.000Z');
player(12, 'SynthAlly1', 3, { origin_system: 3, ...scanned(11) });

// Foreign, confirmed.
player(20, 'SynthRival1', 2, { origin_system: 3, ...scanned(12) });
// No origin from the game; a profile scrape recorded a home 3 squares away, and their
// largest planet sits 40 away. Home wins: it is the first planet on their profile.
player(21, 'SynthRival2', 2, { home_system_id: 2, ...scanned(5) });
planet.run(2101, 4, 1, 21, 9000);
// No origin and no home: the largest planet (Mid, 10 away) stands in.
player(22, 'SynthRival3', 2, { ...scanned(10) });
planet.run(2201, 3, 1, 22, 9000);
planet.run(2202, 4, 2, 22, 100);

// Foreign, possible.
player(30, 'SynthRival4', 2, { origin_system: 3, science_level: 12 });
// Largest planet 40 away, a small one 3 away: reaches only on the safe assumption.
player(31, 'SynthRival5', 2, { ...scanned(6) });
planet.run(3101, 4, 3, 31, 9000);
planet.run(3102, 2, 4, 31, 100);

// Not listed.
player(40, 'SynthRival6', 2, { origin_system: 4, ...scanned(12) });
// Resigned accounts. Both would otherwise show on every system.
player(41, 'SynthGone1', 2, { science_level: 30, resigned_at: '2026-12-01 00:00:00' });
player(42, 'SynthGone2', 2, { science_level: 30, joined: 'N/A' });
// Resigned once, then joined again: the stamp is older than this life of the account.
player(43, 'SynthBack1', 2, { science_level: 30, joined: '2026-12-05', resigned_at: '2026-12-01 00:00:00' });

const names = list => (list || []).map(r => r.name).sort();

(async () => {
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));

    try {
        console.log('\n── A mapped system ' + '─'.repeat(45));
        const res = await getJson(server, '/hub-api/intel/system-vision/1');
        const b = res.body || {};
        ok('responds 200, known', res.status === 200 && b.success === true && b.known === true, res);
        ok('names the system it answered for', b.system && b.system.id === 1 && b.system.name === 'Target', b.system);

        ok('confirmed: reached from the game origin, the home system and the largest planet',
            names(b.confirmed).join() === 'SynthRival1,SynthRival2,SynthRival3', names(b.confirmed));
        const r2 = (b.confirmed || []).find(r => r.name === 'SynthRival2');
        ok('the home system stands in for a missing origin ahead of the largest planet, and is marked as an estimate',
            r2 && r2.note === 'origin-estimated' && r2.needed === 3, r2);
        const r3 = (b.confirmed || []).find(r => r.name === 'SynthRival3');
        ok('with no home either, the largest planet is the estimate', r3 && r3.note === 'origin-estimated' && r3.needed === 10, r3);

        ok('possible: an unscanned player in range, and one who reaches only from their nearest holding',
            names(b.possible).join() === 'SynthBack1,SynthRival4,SynthRival5', names(b.possible));
        const r5 = (b.possible || []).find(r => r.name === 'SynthRival5');
        ok('the nearest holding is named on the row', r5 && r5.note === 'nearest-holding' && r5.noteSystem && r5.noteSystem.name === 'Near', r5);

        ok('friendly: own alliance and the allied list, whatever case the setting was typed in',
            names(b.friendly).join() === 'SynthAlly1,SynthMember1,SynthMember2', names(b.friendly));
        const m1 = (b.friendly || []).find(r => r.name === 'SynthMember1');
        ok('a member\'s own Science page read is used as their biology', m1 && m1.bio === 14 && m1.ceiling === false, m1);
        const m2 = (b.friendly || []).find(r => r.name === 'SynthMember2');
        ok('an unreadable Science row falls back to the science level instead of failing the request',
            m2 && m2.ceiling === true && m2.note === 'by-science', m2);

        const everyone = [...names(b.confirmed), ...names(b.possible), ...names(b.friendly)];
        ok('a player out of range is in no list', !everyone.includes('SynthRival6'), everyone);
        ok('resigned accounts are left out, by resigned_at and by joined = N/A',
            !everyone.includes('SynthGone1') && !everyone.includes('SynthGone2'), everyone);
        ok('an account that resigned and then joined again is listed — resigned_at is not cleared on return',
            names(b.possible).includes('SynthBack1'), names(b.possible));
        ok('nobody is in two lists', new Set(everyone).size === everyone.length, everyone);
        ok('unplaced is a number', Number.isInteger(b.unplaced), b.unplaced);

        console.log('\n── Systems the hub cannot place ' + '─'.repeat(32));
        const missing = await getJson(server, '/hub-api/intel/system-vision/999');
        ok('a system id not on record answers known: false', missing.status === 200 && missing.body && missing.body.known === false, missing);
        const uncharted = await getJson(server, '/hub-api/intel/system-vision/5');
        ok('a system without coordinates answers known: false, not a list measured from 0,0',
            uncharted.status === 200 && uncharted.body && uncharted.body.known === false && !uncharted.body.confirmed, uncharted);
        const bad = await getJson(server, '/hub-api/intel/system-vision/abc');
        ok('an id that is not a number is a 400', bad.status === 400, bad);
    } finally {
        server.close();
    }

    console.log(failed ? `\n${failed} FAILED` : '\nall passed');
    process.exit(failed ? 1 : 0);
})();
