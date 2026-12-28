// Issue #376: a member with a short id was renamed to somebody else. The alliance page
// scrape looked each member's name up with a[href^="/Game/Players/Profile/<id>"], which is a
// PREFIX match: for member 4 it also matches /Profile/423, and the first one on the page
// won. The hub then stored 423's name on player 4, so the Trade Agreements Board lost one
// trader and showed the other player twice, until a later sync put the real name back.
//
// Runs the real scrapeAlliance against a small stand-in for the page. Synthetic names.
//
// Run with: node src/utils/alliance-member-names.test.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failed = 0;
function ok(desc, cond, detail) {
    if (cond) { console.log(`  ok - ${desc}`); }
    else { failed++; console.error(`  NOT OK - ${desc}${detail !== undefined ? '  -> ' + JSON.stringify(detail) : ''}`); }
}

console.log('alliance-member-names.test.js');

require('../../public/js/utils/parse-number.js');
require('../../public/js/utils/scrape-report.js');

const source = fs.readFileSync(path.join(__dirname, '../../public/js/scrapers/alliance-parser.js'), 'utf8')
    .replace(/^import .*$/gm, '')
    .replace(/^export /gm, '');

const anchor = (href, text = '') => ({ innerText: text, getAttribute: (name) => (name === 'href' ? href : null) });

// Understands only what the scrape needs: a[href^="…"] and a[href*="…"], in page order.
function pageOf(links) {
    const match = (sel) => {
        const m = /^a\[href([\^*])="([^"]*)"\]$/.exec(sel);
        if (!m) return [];
        return links.filter(a => (m[1] === '^' ? a.getAttribute('href').startsWith(m[2]) : a.getAttribute('href').includes(m[2])));
    };
    return { querySelectorAll: match, querySelector: (sel) => match(sel)[0] || null };
}

// members: [id, name] in page order, each a profile link followed by a member button.
async function scrape(members, { suffix = '' } = {}) {
    const links = [anchor('/Game/Ranking/Alliance?allianceId=77')];
    for (const [id, name] of members) {
        if (name !== null) links.push(anchor(`/Game/Players/Profile/${id}${suffix}`, name));
        links.push(anchor(`/Game/Alliance/Member/${id}`));
    }
    const posts = [];
    const context = vm.createContext({
        console: { log() {}, warn() {}, error() {} },
        document: pageOf(links), window: {}, URL,
        AWScrape: globalThis.AWScrape, AWNumber: globalThis.AWNumber, AWGameRate: { gameFetch: null },
        fetch: async (url, options) => { posts.push(JSON.parse(options.body)); return { ok: true }; },
    });
    vm.runInContext(source, context);
    await vm.runInContext('scrapeAlliance()', context);
    return posts.length ? Object.fromEntries(posts[0].members.map(m => [m.id, m.name])) : null;
}

(async () => {
    let r = await scrape([[423, 'Bravo'], [4, 'Trader'], [24, 'Echo'], [244, 'Juliet']]);
    ok('member 4 keeps their own name when 423 comes first', r && r[4] === 'Trader', r);
    ok('and 423 keeps theirs', r && r[423] === 'Bravo', r);

    r = await scrape([[244, 'Juliet'], [24, 'Echo']]);
    ok('same for 24 behind 244', r && r[24] === 'Echo' && r[244] === 'Juliet', r);

    r = await scrape([[423, 'Bravo'], [4, 'Trader']], { suffix: '?tab=1' });
    ok('a link with a query string still counts as that member', r && r[4] === 'Trader' && r[423] === 'Bravo', r);

    r = await scrape([[423, 'Bravo'], [4, null]]);
    ok('a member without a profile link of their own is skipped, not given a neighbour\'s name', r && !(4 in r) && r[423] === 'Bravo', r);

    console.log(failed === 0 ? 'All checks passed' : `${failed} check(s) failed`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('THREW:', e); process.exit(1); });
