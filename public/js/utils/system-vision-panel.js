// The system page's "who sees this system" panel as HTML — three collapsed tables and a
// one-line headline. Pure and DOM-free, same UMD pattern as system-plan-panel.js and for
// the same reason: the wording and the counts are the part worth testing in Node
// (src/utils/system-vision-panel.test.js); where the panel is inserted and the
// click-to-expand toggle live in page-injections.js.
//
// The lists arrive already sorted and already decided, from
// GET /hub-api/intel/system-vision/:id (src/utils/system-vision.js). Nothing here judges
// who sees what; it only says it.
//
// LOADING: dual Node/browser, no imports.
//   • Node:    require('../../public/js/utils/system-vision-panel.js')
//   • Browser: import '../utils/system-vision-panel.js';  then globalThis.AWSystemVisionPanel
(function(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.AWSystemVisionPanel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {

    function esc(v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, c => (
            { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
        ));
    }

    // Red is a recorded biology that reaches. Yellow is a "may": a science ceiling, or a
    // safe assumption about where they started. Green is ours. The titles carry that
    // difference in words too, for anyone who cannot tell the borders apart.
    const SECTIONS = [
        { kind: 'confirmed', list: 'confirmed', title: 'Sees this system', border: '#a33', icon: 'bi-eye-fill' },
        { kind: 'possible', list: 'possible', title: 'May see this system', border: '#a80', icon: 'bi-eye' },
        { kind: 'friendly', list: 'friendly', title: 'Friendly vision', border: '#3a7', icon: 'bi-shield-check' },
    ];

    // Plain text; the caller escapes. An unknown code says nothing rather than something
    // wrong — a newer server must not make an older tab print a raw key.
    function describeNote(row) {
        const r = row || {};
        switch (r.note) {
            case 'whole-map': return 'sees the whole map';
            case 'may-whole-map': return 'may see the whole map (biology never scanned)';
            case 'origin-estimated': return 'origin estimated';
            case 'nearest-holding': {
                const s = r.noteSystem || {};
                return `if their origin is ${s.name ? s.name + ' ' : ''}[${s.id}]`;
            }
            case 'intel-outdated': return `intel outdated (recorded bio ${r.recordedBio})`;
            case 'never-scanned': return 'biology never scanned';
            case 'by-science': return 'estimated from science level';
            default: return '';
        }
    }

    const CELL = 'padding:2px 8px;text-align:left;white-space:nowrap;';

    function rowHtml(r, formatIntelAge) {
        // "≤ N" for a ceiling: the science level is the highest biology could be at, and
        // printing it as a bare number would make a guess look like a reading.
        const bio = r.ceiling ? `≤ ${esc(r.bio)}` : esc(r.bio);
        const needs = r.wholeMap ? 'whole map' : (r.needed == null ? '—' : esc(r.needed));
        const age = r.intel_updated_at && typeof formatIntelAge === 'function' ? formatIntelAge(r.intel_updated_at) : '';
        return `
                        <tr>
                            <td style="${CELL}"><a href="/Game/Players/Profile/${esc(r.player_id)}">${esc(r.name)}</a></td>
                            <td style="${CELL}">${esc(r.ally_tag)}</td>
                            <td style="${CELL}">${bio}</td>
                            <td style="${CELL}">${needs}</td>
                            <td style="${CELL}color:#888;">${esc(age)}</td>
                            <td style="${CELL}white-space:normal;color:#aaa;">${esc(describeNote(r))}</td>
                        </tr>`;
    }

    function sectionHtml(section, rows, formatIntelAge) {
        const body = rows.length ? `
                    <div style="overflow-x:auto;">
                    <table style="width:100%;font-size:0.9em;border-collapse:collapse;">
                        <thead><tr style="color:#888;">
                            <th style="${CELL}">Player</th><th style="${CELL}">Alliance</th><th style="${CELL}">Bio</th><th style="${CELL}">Needs</th><th style="${CELL}">Intel from</th><th style="${CELL}">Note</th>
                        </tr></thead>
                        <tbody>${rows.map(r => rowHtml(r, formatIntelAge)).join('')}
                        </tbody>
                    </table>
                    </div>` : `
                    <div style="color:#888;">Nobody.</div>`;
        return `
            <div class="mt-2" data-aw-svision-kind="${section.kind}" style="border:1px solid ${section.border};border-left-width:4px;border-radius:4px;background:#1a1a1a;">
                <div data-aw-svision-toggle role="button" style="cursor:pointer;padding:6px 10px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
                    <span><i class="bi ${section.icon} me-2" style="color:${section.border};"></i><strong>${section.title} (${rows.length})</strong></span>
                    <i class="bi bi-chevron-down" data-aw-svision-chevron></i>
                </div>
                <div data-aw-svision-body style="display:none;padding:0 10px 10px;">${body}
                </div>
            </div>`;
    }

    // `formatIntelAge` is injected rather than imported, as system-plan-panel.js does with
    // formatUpdatedAt: sqlite-time.js already owns how a stored timestamp is read.
    function buildSystemVisionHtml(data, { formatIntelAge } = {}) {
        const d = data || {};
        const lists = {
            confirmed: Array.isArray(d.confirmed) ? d.confirmed : [],
            possible: Array.isArray(d.possible) ? d.possible : [],
            friendly: Array.isArray(d.friendly) ? d.friendly : [],
        };
        const unplaced = Number.isInteger(d.unplaced) && d.unplaced > 0 ? d.unplaced : 0;
        // Said out loud because a gap that is not shown reads as "nobody else sees this".
        const footer = unplaced ? `
            <div class="mt-1" style="color:#888;font-size:0.85em;">${unplaced} ${unplaced === 1 ? 'player' : 'players'} could not be judged: no origin or no science data on record.</div>` : '';

        return `
        <div class="col-md-12">
            <div class="mt-2" style="font-size:0.9em;"><i class="bi bi-binoculars me-2"></i>Vision on this system: ${lists.confirmed.length} confirmed · ${lists.possible.length} possible · ${lists.friendly.length} friendly</div>${SECTIONS.map(s => sectionHtml(s, lists[s.list], formatIntelAge)).join('')}${footer}
        </div>`;
    }

    return { buildSystemVisionHtml, describeNote, esc };
});
