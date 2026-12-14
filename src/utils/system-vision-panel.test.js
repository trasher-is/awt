// The system page's three vision tables as HTML — pure, so this runs without a browser.
//
// Every name here is invented.
//
// Run with: node src/utils/system-vision-panel.test.js

const { buildSystemVisionHtml, describeNote, esc } = require('../../public/js/utils/system-vision-panel.js');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
    if (cond) { pass++; console.log(`  ✅ ${name}`); }
    else { fail++; console.log(`  ❌ ${name}${detail !== undefined ? '  -> ' + JSON.stringify(detail) : ''}`); }
};

console.log('system-vision-panel.test.js');

const row = (fields = {}) => ({
    player_id: 1, name: 'SynthRival1', ally_tag: 'RUST', bio: 12, ceiling: false, recordedBio: null,
    needed: 10, wholeMap: false, note: null, noteSystem: null, intel_updated_at: null, margin: 2, ...fields,
});
// The body of one section, so an assertion about one table cannot be satisfied by another.
function section(html, kind) {
    const start = html.indexOf(`data-aw-svision-kind="${kind}"`);
    if (start < 0) return '';
    const next = html.indexOf('data-aw-svision-kind="', start + 10);
    return html.slice(start, next < 0 ? html.length : next);
}

console.log('\n── Counts and structure ' + '─'.repeat(52));
{
    const html = buildSystemVisionHtml({
        confirmed: [row(), row({ player_id: 2, name: 'SynthRival2' }), row({ player_id: 3, name: 'SynthRival3' })],
        possible: [row({ player_id: 4, name: 'SynthRival4', ceiling: true, note: 'never-scanned' })],
        friendly: [],
        unplaced: 0,
    });

    ok('the headline answers "how many" in one line',
        html.includes('Vision on this system: 3 confirmed · 1 possible · 0 friendly'), html.slice(0, 400));
    ok('each table carries its own count in the title',
        html.includes('Sees this system (3)') && html.includes('May see this system (1)') && html.includes('Friendly vision (0)'));
    ok('there are exactly three sections, in the order red, yellow, green',
        [...html.matchAll(/data-aw-svision-kind="(\w+)"/g)].map(m => m[1]).join() === 'confirmed,possible,friendly');
    ok('every section has a toggle, a body and a chevron for the wiring',
        (html.match(/data-aw-svision-toggle/g) || []).length === 3
        && (html.match(/data-aw-svision-body/g) || []).length === 3
        && (html.match(/data-aw-svision-chevron/g) || []).length === 3);
    ok('all three start collapsed', (html.match(/data-aw-svision-body[^>]*display:\s*none/g) || []).length === 3);
    ok('an empty table still shows, and says so', section(html, 'friendly').includes('Nobody.'));
    ok('a table with rows does not say "Nobody."', !section(html, 'confirmed').includes('Nobody.'));
    ok('the column heads are there', ['Player', 'Alliance', 'Bio', 'Needs', 'Intel age', 'Note'].every(h => section(html, 'confirmed').includes(`>${h}<`)));
    ok('the three borders differ, so the tables read as red, yellow and green',
        section(html, 'confirmed').includes('#a33') && section(html, 'possible').includes('#a80') && section(html, 'friendly').includes('#3a7'));
    ok('no footer when everyone could be judged', !html.includes('could not be judged'));
}

console.log('\n── Cells ' + '─'.repeat(67));
{
    const html = buildSystemVisionHtml({
        confirmed: [
            row({ player_id: 7, name: 'SynthRival7', bio: 12, needed: 10 }),
            row({ player_id: 8, name: 'SynthRival8', bio: 27, needed: null, wholeMap: true, note: 'whole-map', ally_tag: null }),
        ],
        possible: [row({ player_id: 9, name: 'SynthRival9', bio: 15, ceiling: true, needed: 10, note: 'intel-outdated', recordedBio: 8, intel_updated_at: '2026-11-01 00:00:00' })],
        friendly: [],
        unplaced: 0,
    }, { formatIntelAge: (v) => `age(${v})` });

    const red = section(html, 'confirmed'), yellow = section(html, 'possible');
    ok('a recorded biology is shown as the number', />12</.test(red), red);
    ok('a science ceiling is shown as "≤ N", never as a reading', yellow.includes('≤ 15'), yellow);
    ok('the Needs cell is the biology the distance requires', />10</.test(red));
    ok('a whole-map player needs "whole map", not a distance', red.includes('whole map'));
    ok('the player name links to the profile', red.includes('href="/Game/Players/Profile/7"') && red.includes('>SynthRival7</a>'), red);
    ok('the alliance tag is shown, and its absence is not "null"', red.includes('RUST') && !red.includes('null'), red);
    ok('the formatIntelAge callback is used, not a hardcoded format', yellow.includes('age(2026-11-01 00:00:00)'), yellow);
    ok('no intel time means an empty age cell, and the callback is not asked', !red.includes('age('), red);
}
{
    const html = buildSystemVisionHtml({ confirmed: [row({ needed: null, bio: 5 })], possible: [], friendly: [], unplaced: 0 });
    ok('a missing distance that is not the whole map shows a dash', section(html, 'confirmed').includes('—'), html);
}

console.log('\n── Notes ' + '─'.repeat(67));
{
    ok('whole-map', describeNote(row({ note: 'whole-map' })) === 'sees the whole map');
    ok('may-whole-map', describeNote(row({ note: 'may-whole-map' })) === 'may see the whole map (biology never scanned)');
    ok('origin-estimated', describeNote(row({ note: 'origin-estimated' })) === 'origin estimated');
    ok('nearest-holding names the system and its id',
        describeNote(row({ note: 'nearest-holding', noteSystem: { id: 72, name: 'Outpost' } })) === 'if their origin is Outpost [72]');
    ok('nearest-holding with no system name still names the id',
        describeNote(row({ note: 'nearest-holding', noteSystem: { id: 72, name: null } })) === 'if their origin is [72]');
    ok('intel-outdated quotes the recorded biology', describeNote(row({ note: 'intel-outdated', recordedBio: 8 })) === 'intel outdated (recorded bio 8)');
    ok('never-scanned', describeNote(row({ note: 'never-scanned' })) === 'biology never scanned');
    ok('by-science', describeNote(row({ note: 'by-science' })) === 'estimated from science level');
    ok('no note is an empty string', describeNote(row({ note: null })) === '' && describeNote(row({ note: 'something-new' })) === '');
}

console.log('\n── Footer ' + '─'.repeat(66));
{
    const one = buildSystemVisionHtml({ confirmed: [], possible: [], friendly: [], unplaced: 1 });
    const two = buildSystemVisionHtml({ confirmed: [], possible: [], friendly: [], unplaced: 2 });
    ok('one player: singular', one.includes('1 player could not be judged: no origin or no science data on record.'), one.slice(-300));
    ok('two players: plural', two.includes('2 players could not be judged: no origin or no science data on record.'), two.slice(-300));
}

console.log('\n── Escaping and bad input ' + '─'.repeat(50));
{
    const html = buildSystemVisionHtml({
        confirmed: [row({ name: '<b>Bad&"', ally_tag: '<i>', note: 'nearest-holding', noteSystem: { id: 3, name: '<script>x</script>' } })],
        possible: [], friendly: [], unplaced: 0,
    });
    ok('a player name is escaped', html.includes('&lt;b&gt;Bad&amp;&quot;') && !html.includes('<b>Bad'), html);
    ok('an alliance tag is escaped', html.includes('&lt;i&gt;') && !html.includes('<i>'), html);
    ok('a system name inside a note is escaped', !html.includes('<script>'), html);
    ok('esc is exported for the wiring', esc('<') === '&lt;');
}
{
    const html = buildSystemVisionHtml({});
    ok('missing lists render as three empty tables, not an exception',
        html.includes('0 confirmed · 0 possible · 0 friendly') && (html.match(/Nobody\./g) || []).length === 3, html.slice(0, 300));
    const html2 = buildSystemVisionHtml(null);
    ok('no data at all likewise', html2.includes('0 confirmed'), html2.slice(0, 200));
}

console.log('\n' + '─'.repeat(75));
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
