// Issue #376: a trader vanished from the Trade Agreements Board and the next member moved
// into their column. "Update" on Alliance Stats walks every member's page and then tells the
// server who is still in the alliance; the server deletes everyone else's stats row, which
// is what the Board and its trader list are built from. The list used to hold only members
// whose own page had loaded, so one failed page read as "this member left".
//
// Runs the real triggerAllianceStatsUpdate from archives.js against stubbed game pages.
//
// Run with: node src/utils/alliance-roster-reconcile.test.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failed = 0;
function ok(desc, cond, detail) {
    if (cond) { console.log(`  ok - ${desc}`); }
    else { failed++; console.error(`  NOT OK - ${desc}${detail !== undefined ? '  -> ' + JSON.stringify(detail) : ''}`); }
}

console.log('alliance-roster-reconcile.test.js');

const source = fs.readFileSync(path.join(__dirname, '../../public/js/ui/archives.js'), 'utf8');
const start = source.indexOf('export async function triggerAllianceStatsUpdate()');
const end = source.indexOf('\n}\n', start) + 3;
const code = source.slice(start, end).replace('export async function', 'async function');
ok('found triggerAllianceStatsUpdate in archives.js', start > 0 && end > start);

// Synthetic roster. `pages` maps a member id to their page: a name, null for a page that
// came back without a profile link, or an Error for a request that failed.
async function runUpdate(ids, pages) {
    const posts = [];
    const overview = {
        querySelectorAll: () => ids.map(id => ({ href: `https://hub.test/Game/Alliance/Member/${id}` })),
    };
    const memberPage = (name) => ({
        querySelectorAll: () => [],
        querySelector: () => (name ? { innerText: name } : null),
    });
    const context = vm.createContext({
        console, window: {},
        document: { getElementById: () => null },
        DOMParser: class { parseFromString(doc) { return doc; } },
        parseTradePartners: () => [],
        refreshAllianceStatsData: async () => {},
        gameFetch: async (url) => {
            const m = String(url).match(/\/Member\/(\d+)/);
            if (!m) return { text: async () => overview };
            const page = pages[m[1]];
            if (page instanceof Error) throw page;
            return { text: async () => memberPage(page) };
        },
        fetch: async (url, options) => { posts.push({ url, body: JSON.parse(options.body) }); return { ok: true }; },
    });
    vm.runInContext(code, context);
    await vm.runInContext('triggerAllianceStatsUpdate()', context);
    return {
        roster: posts.filter(p => p.url === '/hub-api/sync/alliance-roster').map(p => p.body.member_ids),
        stats: posts.filter(p => p.url === '/hub-api/sync/alliance-stats').map(p => p.body.player_id),
    };
}

(async () => {
    let r = await runUpdate([1, 2, 3], { 1: 'Alpha', 2: 'Trader', 3: 'Zulu' });
    ok('every page loaded: the roster is everyone listed', JSON.stringify(r.roster) === '[[1,2,3]]', r.roster);

    r = await runUpdate([1, 2, 3], { 1: 'Alpha', 2: new Error('timeout'), 3: 'Zulu' });
    ok('a member whose page failed is still reported as a member', JSON.stringify(r.roster) === '[[1,2,3]]', r.roster);
    ok('but no stats are sent for them', JSON.stringify(r.stats) === '[1,3]', r.stats);

    r = await runUpdate([1, 2, 3], { 1: 'Alpha', 2: null, 3: 'Zulu' });
    ok('so is a member whose page carried no profile link', JSON.stringify(r.roster) === '[[1,2,3]]', r.roster);

    r = await runUpdate([1, 3], { 1: 'Alpha', 3: 'Zulu' });
    ok('someone no longer on the alliance page is left out, so they are removed', JSON.stringify(r.roster) === '[[1,3]]', r.roster);

    r = await runUpdate([], {});
    ok('an empty alliance page reports no roster at all', r.roster.length === 0, r.roster);

    console.log(failed === 0 ? 'All checks passed' : `${failed} check(s) failed`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('THREW:', e); process.exit(1); });
