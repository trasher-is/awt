import { esc } from '../utils/escape.js';
import { readUtcTimestamp } from '../utils/fleet-time.js';
import '../utils/sqlite-time.js';    // side-effect import: puts the model on globalThis
import '../utils/game-rate-limit.js';
import '../utils/game-tables.js';    // side-effect import: empire-model.js's own dependency
import '../utils/travel-model.js';   // side-effect import: empire-model.js's own dependency
import '../utils/empire-model.js';   // side-effect import: TRAIT_PCT, the ONE source for race-bonus %/point
import '../utils/aw-api.js';         // side-effect import: getTravelTime, for initColonizeLaunchWindows
import '../utils/login-gaps.js';     // side-effect import: AWLoginGaps, the profile's quiet-window analysis
import '../utils/manual-intel-form.js'; // side-effect import: AWManualIntelForm, the screenshot-entry form
import '../utils/player-history-parser.js'; // side-effect import: AWPlayerHistory, old names off the History page
import '../utils/system-plan-panel.js'; // side-effect import: AWSystemPlanPanel, the collapsed system-plan panel's HTML
import '../utils/system-vision-panel.js'; // side-effect import: AWSystemVisionPanel, the "who sees this system" tables' HTML
import '../utils/social-hint.js';    // side-effect import: AWSocialHint, the Science page's Social marker (needs game-tables above)
import '../utils/research-time.js';  // side-effect import: AWResearch, research time shared by the calculator and the Economy countdown
import '../utils/fleet-launch-target-dossier.js'; // side-effect import: AWTargetDossier, the launch-form target-info render logic
import '../utils/intel-freshness.js'; // side-effect import: AWIntelFreshness, which intel tables on a profile are live
import '../utils/bio-reach.js';       // side-effect import: AWBioReach, the wording of each Biology threat row
import { scrapeSystemById } from '../scrapers/system-parser.js';
const { gameFetch } = globalThis.AWGameRate;
const { formatSqliteUtc, formatLocalDateTime, parseTimestamp } = globalThis.AWSqliteTime;
const LoginGaps = globalThis.AWLoginGaps;
const SocialHint = globalThis.AWSocialHint;
const BioReach = globalThis.AWBioReach;
const Research = globalThis.AWResearch;
const Tables = globalThis.AWTables;
const { TRAIT_PCT } = globalThis.AWEmpire.constants;
const { getTravelTime } = globalThis.AWApi;
const { buildTargetDossierHtml } = globalThis.AWTargetDossier;

// The game's UTC-backed ranking timestamps expose their source in data-utc. Only
// normalize leaf timestamp spans already displaying a clock: date-only labels, native
// countdowns, nested controls, and arbitrary page text retain their original semantics.
// Keep source attributes intact for the game's own code and the ranking scraper.
export function initLocalGameTimestamps() {
    for (const el of document.querySelectorAll('span[data-utc]')) {
        if (el.children.length || el.closest('.timer, .timer-active, [data-timer], [data-at-datetime]')) continue;
        if (!/\b\d{1,2}:\d{2}\b/.test(el.textContent || '')) continue;
        const date = parseTimestamp(el.getAttribute('data-utc'));
        if (!date) continue;
        const label = formatLocalDateTime(date);
        if (el.textContent !== label) el.textContent = label;
    }
}

// .NET TimeSpan text as the game renders it in a progress bar's title: "[D.]HH:MM:SS",
// e.g. "1.19:16:10" (1 day 19h16m10s) or "10:38:06" (no day prefix under 24h). Returns
// total seconds, or null if the text doesn't match.
function parseTimeSpanSeconds(text) {
    const m = text.match(/^(?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})$/);
    if (!m) return null;
    const days = parseInt(m[1] || '0', 10);
    const hours = parseInt(m[2], 10);
    const minutes = parseInt(m[3], 10);
    const seconds = parseInt(m[4], 10);
    return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

export function initPlanetPopTimers() {
    if (!window.location.pathname.toLowerCase().includes('/game/planets')) return;

    if (!document.getElementById('custom-pop-timer-styles')) {
        const style = document.createElement('style');
        style.id = 'custom-pop-timer-styles';
        style.textContent = `
            @media (max-width: 767.98px) {
                .custom-pop-timer {
                    font-size: 8pt !important;
                }
                .custom-pop-timer-date {
                    display: none !important;
                }
            }
        `;
        document.head.appendChild(style);
    }

    document.querySelectorAll('.progress-bar-timed').forEach(barContainer => {
        const title = barContainer.getAttribute('title') || "";
        const durMatch = title.match(/Duration:\s*([a-zA-Z0-9\.\s:]+)/);
        if (!durMatch) return;
        if (barContainer.querySelector('.custom-pop-timer')) return;

        let durationText = durMatch[1].trim();
        // Issue #145: "Duration" alone (e.g. "1d 19:16:10") only says how long is left, not
        // when it lands — add the exact finish date/time too, same idea as
        // initScienceTimers' "(Mon DD HH:MM)" badge next to its native countdown.
        const totalSeconds = parseTimeSpanSeconds(durationText);
        durationText = durationText.replace(/^(\d+)\./, '$1d ');

        const timerDiv = document.createElement('div');
        timerDiv.className = 'custom-pop-timer';
        timerDiv.innerText = durationText;

        timerDiv.style.position = 'absolute';
        timerDiv.style.top = '50%';
        timerDiv.style.transform = 'translateY(-50%)';
        timerDiv.style.left = '6px';
        timerDiv.style.zIndex = '10';
        timerDiv.style.color = '#ffffff';
        timerDiv.style.fontFamily = 'monospace';
        timerDiv.style.fontSize = '9pt';
        timerDiv.style.fontWeight = 'bold';
        timerDiv.style.whiteSpace = 'nowrap';
        timerDiv.style.pointerEvents = 'none';

        if (totalSeconds != null) {
            const finishDate = new Date(Date.now() + totalSeconds * 1000);
            const dateStr = formatLocalDateTime(finishDate, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
            const dateSpan = document.createElement('span');
            dateSpan.className = 'custom-pop-timer-date';
            dateSpan.style.cssText = 'margin-left: 6px; color: #ccc; font-size: 8pt; font-weight: normal;';
            dateSpan.innerText = dateStr;
            timerDiv.appendChild(dateSpan);
        }

        barContainer.style.position = 'relative';
        barContainer.appendChild(timerDiv);

        const progressText = barContainer.querySelector('.progress-text');
        if (progressText) {
            progressText.classList.add('d-none', 'd-md-block');
        }
    });
}

export async function initScienceCultureCalc() {
    if (!window.location.pathname.toLowerCase().includes('/game/science')) return;

    const headers = document.querySelectorAll('th');
    let production = 0;
    headers.forEach(th => {
        if (th.innerText.includes('Culture')) {
            const matchText = th.innerText.match(/\+([^/]+)\/h/);
            if (matchText) {
                production = parseLocaleNumber(matchText[1]);
            }
        }
    });

    const rows = document.querySelectorAll('table tbody tr');
    let targetRow = null;
    let currentLevel = 0;

    rows.forEach(row => {
        const text = row.innerText;
        if ((text.includes('Culture') || text.includes('Cul')) && !text.includes('Science')) {
            const lvlCell = row.cells[1];
            if (lvlCell) {
                const lvl = parseInt(lvlCell.innerText.trim(), 10);
                if (!isNaN(lvl)) {
                    currentLevel = lvl;
                    targetRow = row;
                }
            }
        }
    });

    if (targetRow && production > 0) {
        if (targetRow.getAttribute('data-calc-injected') === 'true' || targetRow.querySelector('.custom-culture-calc-container')) return;
        
        targetRow.setAttribute('data-calc-injected', 'true');

        const timer = targetRow.querySelector('.timer-active');
        const currentSeconds = timer ? parseInt(timer.getAttribute('data-value'), 10) : 0;

        try {
            const res = await gameFetch('/Info/CultureTable');
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const infoRows = doc.querySelectorAll('table tbody tr');

            const getPointsForLevel = (lvl) => {
                for (const r of infoRows) {
                    const cells = r.querySelectorAll('td');
                    if (cells.length >= 2 && parseInt(cells[0].innerText, 10) === lvl) {
                        return parseInt(cells[1].innerText.replace(/\s/g, '').replace(/[\.,]/g, ''), 10) || 0;
                    }
                }
                return 0;
            };

            const nextLevels = [];
            let cumulativeSeconds = currentSeconds;

            for (let i = 1; i <= 3; i++) {
                const targetLvl = currentLevel + i;
                let secondsToReach = 0;

                if (i === 1) {
                    secondsToReach = currentSeconds;
                } else {
                    const points = getPointsForLevel(targetLvl);
                    if (points > 0) {
                        cumulativeSeconds += (points / production) * 3600;
                    }
                    secondsToReach = cumulativeSeconds;
                }

                if (secondsToReach > 0) {
                    const finishDate = new Date(Date.now() + secondsToReach * 1000);
                    const dateStr = formatLocalDateTime(finishDate, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

                    nextLevels.push({
                        lvl: targetLvl,
                        duration: formatDuration(secondsToReach),
                        date: dateStr
                    });
                }
            }

            if (nextLevels.length > 0) {
                const container = document.createElement('div');
                container.className = 'custom-culture-calc-container';
                container.style.marginTop = "4px";
                container.style.fontSize = "11px"; // Set to 11px size
                container.style.color = "#aaa";
                
                nextLevels.forEach(item => {
                    const line = document.createElement('div');
                    // Label styling flipped to normal grey; duration wrapped in bold white span
                    line.innerHTML = `<span style="color:#aaa; font-weight:normal;">Lvl ${item.lvl}:</span> <span style="color:#fff; font-weight:bold;">${item.duration}</span> <span style="color:#888;">(${item.date})</span>`;
                    container.appendChild(line);
                });

                if (targetRow.cells[2]) {
                    targetRow.cells[2].appendChild(container);
                }
            }
        } catch (e) {
            console.error("Calc Error", e);
            targetRow.removeAttribute('data-calc-injected');
        }
    }
}

// ---------------------------------------------------------------
// COLONIZATION FORCE LAUNCH WINDOWS (Science page, next to the Culture row)
// "When do I need to launch, so the force lands only after the next culture slot is
// actually open?" A force that arrives too early just sits there wasted — taking a planet
// needs a free slot at the moment it lands, not merely by the time it's built — so this
// computes the EARLIEST safe launch time per planned target, free or held by another
// player (2026-09-25: held targets used to be skipped, which hid a member's real target
// with no explanation): arrival must be at or after the next culture level-up AND at or
// after the standard server cycle tick that actually applies it (culture level-ups, like
// every other stat, only take effect when that 5-min cycle runs — landing one second
// before it does not yet have the slot). Requires: the culture row's own live timer
// (seconds until the NEXT level — no CultureTable fetch needed, unlike
// initScienceCultureCalc's level+2/+3 look-ahead), the "Standard server hosting cycle"
// badge in the page footer (its own timer, to find the cycle's tick alignment), the
// player's own Energy science level (ships' speed bonus, read straight off this same
// page), and GET /hub-api/intel/colonize-launch-windows for the launch origin (v1: always
// home, per the user) and the list of colonizable plans.
// ---------------------------------------------------------------

// One of the footer's cycle badges (Standard server / Fleet hosting / Trade), found by its
// tooltip text rather than by data-repeat, since a repeat interval is an implementation
// detail that could coincidentally collide with another cycle's.
function findCycleTimer(titlePattern) {
    const nodes = document.querySelectorAll('[data-timer][data-at-datetime]');
    for (const el of nodes) {
        const badge = el.closest('[title], [data-bs-original-title]');
        const title = (badge && (badge.getAttribute('data-bs-original-title') || badge.getAttribute('title'))) || '';
        if (titlePattern.test(title)) return el;
    }
    return null;
}
function findServerCycleTimer() { return findCycleTimer(/standard server hosting cycle/i); }
function findFleetCycleTimer() { return findCycleTimer(/fleet hosting cycle/i); }

// The next tick of a repeating cycle at or after `targetMs`, given one known tick's
// timing (secondsUntilNextTick, read live off the page right now).
function nextCycleTickAtOrAfter(targetMs, secondsUntilNextTick, repeatSeconds) {
    const firstTickMs = Date.now() + secondsUntilNextTick * 1000;
    if (targetMs <= firstTickMs) return firstTickMs;
    const repeatMs = repeatSeconds * 1000;
    const ticksNeeded = Math.ceil((targetMs - firstTickMs) / repeatMs);
    return firstTickMs + ticksNeeded * repeatMs;
}

export async function initColonizeLaunchWindows() {
    if (!window.location.pathname.toLowerCase().includes('/game/science')) return;

    // Find the Culture row exactly like initScienceCultureCalc does, and read its live
    // timer directly — the seconds remaining until the CURRENTLY IN-PROGRESS level, i.e.
    // the very next one, which is all a launch-window calc needs (unlike the level+2/+3
    // look-ahead elsewhere on this page, no CultureTable fetch is required here).
    let cultureRow = null;
    document.querySelectorAll('table tbody tr').forEach(row => {
        const text = row.innerText;
        if ((text.includes('Culture') || text.includes('Cul')) && !text.includes('Science') && row.cells[1]) {
            if (!isNaN(parseInt(row.cells[1].innerText.trim(), 10))) cultureRow = row;
        }
    });
    if (!cultureRow) return;

    // Claim this row SYNCHRONOUSLY, before any await below — same fix as
    // initScienceCultureCalc's data-calc-injected. The native timers on this page tick
    // every second via their own DOM updates, each of which re-triggers spy.js's
    // MutationObserver-driven view hook; checking "does the final container exist yet"
    // is not enough, because this function is async and multiple invocations can all pass
    // that check before the FIRST one has gotten far enough to create it, each starting
    // its own full (rate-limited, multi-second) run and appending a duplicate. A flag set
    // before the first await closes that window (2026-09-02 fix — this exact bug produced
    // seven stacked copies within moments of the page loading).
    if (cultureRow.getAttribute('data-colonize-injected') === 'true') return;
    cultureRow.setAttribute('data-colonize-injected', 'true');

    const cultureTimer = cultureRow.querySelector('.timer-active');
    if (!cultureTimer) return; // not currently researching culture — no ETA to plan around
    const secondsToNextCulture = parseInt(cultureTimer.getAttribute('data-value'), 10) || 0;
    if (secondsToNextCulture <= 0) return;

    const cycleTimer = findServerCycleTimer();
    if (!cycleTimer) return; // footer not present/rendered yet — try again next view pass
    // The footer's own cycle badges expose their countdown as data-seconds, NOT data-value
    // (that's the per-row .timer[-active] convention used elsewhere on this page, e.g.
    // cultureTimer above) — confirmed live (2026-09-03) after this originally shipped
    // reading the wrong attribute and silently computing everything from 0 seconds instead.
    const cycleSeconds = parseInt(cycleTimer.getAttribute('data-seconds'), 10) || 0;
    const cycleRepeat = parseInt(cycleTimer.getAttribute('data-repeat'), 10) || 0;
    if (cycleRepeat <= 0) return;

    const cultureLevelUpMs = Date.now() + secondsToNextCulture * 1000;
    // One extra full cycle on top of the first tick at/after the level-up (2026-09-02, per
    // the user: landing exactly ON that boundary tick is too tight a margin — nothing
    // guarantees the server has actually finished applying THAT tick's culture update the
    // instant it fires, e.g. a level-up landing at :04:59 with a cycle at :05:00 could still
    // process after a ship arriving right at :05:00. Arriving a full cycle later than the
    // earliest possible tick costs a few extra minutes of wait but removes that risk.
    const arrivalCutoffMs = nextCycleTickAtOrAfter(cultureLevelUpMs, cycleSeconds, cycleRepeat) + cycleRepeat * 1000;

    let data;
    try {
        const res = await fetch('/hub-api/intel/colonize-launch-windows');
        data = await res.json();
    } catch (e) {
        console.warn('[Spy] colonize launch-windows fetch failed:', e.message);
        cultureRow.removeAttribute('data-colonize-injected'); // transient network hiccup — allow a later retry
        return;
    }
    if (!data || !data.success || !data.origin || !Array.isArray(data.plans) || !data.plans.length) return;

    // No launch planet on record: say so. A time computed from a guessed planet looks exactly
    // like a real one and can be hours off (2026-11-23).
    if (!Number.isInteger(data.origin.planet_index)) {
        const note = document.createElement('div');
        note.id = 'custom-colonize-windows';
        note.style.cssText = 'margin-top:4px;font-size:11px;color:#e8a;';
        note.textContent = 'Launch times: your home planet is not known yet. Open your own player profile once, then reload this page.';
        if (cultureRow.cells[4]) cultureRow.cells[4].appendChild(note);
        return;
    }

    const energyState = readScienceState(SCIENCES.find(s => s.name === 'Energy'));
    const energyLevel = energyState ? energyState.level : 0;

    const results = [];
    for (const plan of data.plans) {
        try {
            const res = await getTravelTime({
                fromSystem: data.origin.system_id, fromPlanetIndex: data.origin.planet_index,
                toSystem: plan.system_id, toPlanetIndex: plan.planet_index, energyLevel,
            });
            if (!res.ok || !res.data || typeof res.data.totalSeconds !== 'number') continue;
            const launchMs = arrivalCutoffMs - res.data.totalSeconds * 1000;
            const launchDate = new Date(launchMs);
            const label = `${plan.system_name} [${plan.system_id}] #${plan.planet_index}`;
            results.push({
                label,
                ownerName: plan.owner_name || null,
                pastDue: launchMs <= Date.now(),
                dateStr: formatLocalDateTime(launchDate, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
            });
        } catch (e) {
            // One bad plan must not block the rest.
            console.warn('[Spy] colonize launch-window calc failed for a plan:', e.message);
        }
    }
    if (!results.length) return;

    const container = document.createElement('div');
    container.id = 'custom-colonize-windows';
    container.style.marginTop = '4px';
    container.style.fontSize = '11px';
    container.style.color = '#aaa';
    const header = document.createElement('div');
    header.innerHTML = '<span style="color:#888;">Earliest time to launch colonization force from home planet<br>to land after culture updates +5mins:</span>';
    container.appendChild(header);
    results.forEach(r => {
        const line = document.createElement('div');
        const timeSpan = r.pastDue
            ? `<span style="color:#e88;font-weight:bold;">launch now</span>`
            : `<span style="color:#fff;font-weight:bold;">${r.dateStr}</span>`;
        // A held target means the force has to win a battle on landing, not just settle.
        const held = r.ownerName ? ` <span style="color:#e8a;" title="Held by another player: the force must win a battle on landing">held by ${esc(r.ownerName)}</span>` : '';
        line.innerHTML = `<span style="color:#aaa;">${esc(r.label)}:</span> ${timeSpan}${held}`;
        container.appendChild(line);
    });

    // cells[3] is the raw points-progress value (e.g. "55.785"), cells[4] is the actual
    // "Remain" time column (e.g. "07:22:28") — confirmed against the live page's real cell
    // layout (2026-09-02). Appended below the existing time text, in that same cell.
    if (cultureRow.cells[4]) cultureRow.cells[4].appendChild(container);
}

// ---------------------------------------------------------------
// SCIENCE LEVEL CALCULATOR (interactive)
// "Pick a science, enter a target level -> total time + finish date."
// Reuses the proven culture-calc maths: read current level + research
// rate + in-progress timer from the page, then divide the remaining
// points-per-level (from the Info table) by the rate.
// ---------------------------------------------------------------
// name = display/level-table key; aliases = how the row's first cell may read
// (the science page abbreviates: Bio Eco E Math Phy Soc Cul). Matched exactly so
// "E" (Energy) doesn't substring-match Eco, etc.
const SCIENCES = [
    { name: 'Biology', aliases: ['biology', 'bio'] },
    { name: 'Economy', aliases: ['economy', 'eco'] },
    { name: 'Energy', aliases: ['energy', 'e'] },
    { name: 'Mathematics', aliases: ['mathematics', 'math'] },
    { name: 'Physics', aliases: ['physics', 'phy'] },
    { name: 'Social', aliases: ['social', 'soc'] },
    { name: 'Culture', aliases: ['culture', 'cul'] },
];
const _pointsTableCache = {};

// Locale-agnostic number parse. The game renders numbers in either "1,039.5" (comma
// thousands, dot decimal) or "1.039,5" / "49,5" (dot thousands, comma decimal) depending
// on locale — so which separator is the decimal can't be hard-coded. Rule: when both
// separators appear, the LAST one is the decimal; when only one appears once, it's the
// decimal unless it sits in thousands position (followed by exactly 3 digits). Mirrors
// trade.js's parseLocaleNumber. The old version assumed comma=decimal, which turned a
// rate like "1,039.5/h" into 1.0395 — ~1000x too slow, giving absurd ETAs (e.g. 186 days
// instead of ~5h) once a rate crossed 1,000 and gained a thousands separator.
function parseLocaleNumber(str) {
    if (str == null) return 0;
    let s = String(str).replace(/[^\d.,]/g, '');
    if (!s) return 0;
    const nComma = (s.match(/,/g) || []).length;
    const nDot = (s.match(/\./g) || []).length;
    let dec = null;
    if (nComma && nDot) {
        dec = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
    } else if (nComma === 1 || nDot === 1) {
        const sep = nComma ? ',' : '.';
        if (s.length - s.lastIndexOf(sep) - 1 !== 3) dec = sep;
    }
    if (dec) s = s.split(dec === ',' ? '.' : ',').join('').replace(dec, '.');
    else s = s.replace(/[.,]/g, '');
    const v = parseFloat(s);
    return isNaN(v) ? 0 : v;
}

// Cumulative incremental points required to advance INTO each level.
async function getPointsTable(url) {
    if (_pointsTableCache[url]) return _pointsTableCache[url];
    const res = await fetch(url);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const map = {};
    doc.querySelectorAll('table tbody tr').forEach(r => {
        const cells = r.querySelectorAll('td');
        if (cells.length >= 2) {
            const lvl = parseInt(cells[0].innerText, 10);
            const pts = parseInt(cells[1].innerText.replace(/\s/g, '').replace(/[.,]/g, ''), 10);
            if (!isNaN(lvl) && !isNaN(pts)) map[lvl] = pts;
        }
    });
    _pointsTableCache[url] = map;
    return map;
}

// Read {level, rate (pts/h), timerSecs, researching} for a science off the page.
// `sci` is a SCIENCES entry { name, aliases }.
// The name cell's own text, WITHOUT anything the hub injected into it. The Social marker and
// the Economy countdown live inside that cell (marked data-hub-inject), and the alias match
// below has to keep working on the next view pass after they are there.
function scienceNameText(cell) {
    // Nothing injected here (every first pass, every row but Social/Economy): the exact
    // reading the calculator always used.
    if (!cell.querySelector('[data-hub-inject]')) return cell.innerText.trim().toLowerCase();
    let text = '';
    cell.childNodes.forEach(node => {
        if (node.nodeType === 1 && node.hasAttribute('data-hub-inject')) return;
        text += node.nodeType === 1 ? node.innerText : node.textContent;
    });
    return text.trim().toLowerCase();
}

// The row whose first cell exactly equals one of the aliases (the page abbreviates names),
// with a numeric level in the second cell.
function findScienceRow(sci) {
    let row = null;
    document.querySelectorAll('table tr').forEach(r => {
        if (row || !r.cells || r.cells.length < 2 || !r.cells[0]) return;
        if (!sci.aliases.includes(scienceNameText(r.cells[0]))) return;
        if (!isNaN(parseInt(r.cells[1].innerText, 10))) row = r;
    });
    return row;
}

function readScienceState(sci) {
    const row = findScienceRow(sci);
    if (!row) return null;
    const level = parseInt(row.cells[1].innerText, 10);

    // Rate is the shared research output, shown in a header like "Science +293.3/h"
    // (or "Culture +X/h"); also tolerate abbreviated "Sci"/"Cul" labels on mobile.
    // You research one science at a time, so all six sciences share the Science rate.
    const labels = sci.name === 'Culture' ? ['Culture', 'Cul'] : ['Science', 'Sci'];
    const rateRe = new RegExp('(?:' + labels.join('|') + ')\\s*\\+([\\d.,\\s\\u00a0]+)\\/h', 'i');
    let rate = 0, bonusPct = 0;
    document.querySelectorAll('th, td').forEach(el => {
        if (rate) return;
        const mm = (el.innerText || '').match(rateRe);
        if (!mm) return;
        rate = parseLocaleNumber(mm[1]);
        // The same header carries a "+X%" bonus badge (research/culture modifier, e.g.
        // "+38.6%" after the flask icon). The displayed rate ALREADY includes it, so we
        // read it to back out the pre-bonus base growth (see baseGrowth) for the what-if
        // inputs. Prefer the .bonus badge; fall back to a "+N%" match in the header text.
        const bonusEl = el.querySelector('.bonus');
        const bm = ((bonusEl && bonusEl.innerText) || el.innerText || '').match(/\+\s*([\d.,]+)\s*%/);
        if (bm) bonusPct = parseLocaleNumber(bm[1]);
    });

    const timer = row.querySelector('.timer-active');
    const timerSecs = timer ? (parseInt(timer.getAttribute('data-value'), 10) || 0) : 0;

    // Base growth = displayed rate with the % bonus removed. One extra research building
    // adds 1 to this base; the bonus (and any what-if extra %) then re-multiplies it.
    const baseGrowth = bonusPct > -100 ? rate / (1 + bonusPct / 100) : rate;

    return { level, rate, bonusPct, baseGrowth, timerSecs, researching: !!timer };
}

// Whether a science is being researched now or sits in the queue — the same icons
// initScienceTimers reads, plus the live timer.
const QUEUE_ICON_SELECTOR = '.bi-1-circle, .bi-2-circle, .bi-3-circle, .bi-repeat';
function isScienceQueued(row) {
    if (!row) return false;
    if (row.querySelector('.timer-active')) return true;
    const queueCell = row.cells[5];
    return !!(queueCell && queueCell.querySelector(QUEUE_ICON_SELECTOR));
}

// ---------------------------------------------------------------
// SOCIAL MARKER — /Game/Science  (issue #138)
// A small triangle next to the Social row when own planets sit at the population cap:
// grey for one planet, amber for half or more, nothing when Social is already queued or
// when the hub has no planets of this member on record. The rule and the tooltip text live
// in public/js/utils/social-hint.js; the planets come from the hub's own database
// (/hub-api/intel/me/planets), so this makes no game request.
// ---------------------------------------------------------------
let _ownPlanets = { at: 0, promise: null };
function getOwnPlanets() {
    // One hub request per minute at most, however often the view hooks re-run.
    if (_ownPlanets.promise && Date.now() - _ownPlanets.at < 60 * 1000) return _ownPlanets.promise;
    _ownPlanets = {
        at: Date.now(),
        promise: fetch('/hub-api/intel/me/planets').then(r => r.json()).catch(() => null),
    };
    return _ownPlanets.promise;
}

export async function initSocialHint() {
    if (!window.location.pathname.toLowerCase().includes('/game/science')) return;
    const sci = SCIENCES.find(s => s.name === 'Social');
    const row = findScienceRow(sci);
    if (!row) return;
    const state = readScienceState(sci);
    if (!state) return;

    const own = await getOwnPlanets();
    // The row may have been re-rendered while the request was in flight.
    const liveRow = findScienceRow(sci);
    if (!liveRow) return;
    const nameCell = liveRow.cells[0];
    let mark = nameCell.querySelector('[data-hub-inject="social-hint"]');

    const result = (own && own.success)
        ? SocialHint.evaluate({ socialLevel: state.level, planets: own.planets, queued: isScienceQueued(liveRow) })
        : { state: 'none' };
    if (result.state === 'none') {
        if (mark) mark.remove();
        return;
    }
    if (!mark) {
        mark = document.createElement('span');
        mark.setAttribute('data-hub-inject', 'social-hint');
        mark.style.cssText = 'margin-left:6px;font-size:10px;vertical-align:middle;cursor:help;';
        mark.textContent = '▲';
        nameCell.appendChild(mark);
    }
    mark.style.color = result.state === 'high' ? '#f59e0b' : '#9ca3af';
    mark.title = SocialHint.message(result);
    mark.setAttribute('aria-label', mark.title);
}

// ---------------------------------------------------------------
// BIOLOGY THREAT PILLS — /Game/Science  (issue #153)
// Next to the Biology row: a red pill counting players with CONFIRMED biology 6+ above your
// own (real intel, has_intel=1), and a yellow pill counting players never bio-scanned whose
// public SCIENCE LEVEL — the documented upper bound on what their biology could be — is 6+
// above yours. Same rule and threshold as the !bio Discord command
// (GET /hub-api/intel/bio-threats), so the two never disagree. Clicking a pill opens a
// small modal listing the matching players, each linking to their profile.
// ---------------------------------------------------------------
let _bioThreats = { at: 0, promise: null };
function getBioThreats() {
    // One hub request per minute at most, however often the view hooks re-run.
    if (_bioThreats.promise && Date.now() - _bioThreats.at < 60 * 1000) return _bioThreats.promise;
    _bioThreats = {
        at: Date.now(),
        promise: fetch('/hub-api/intel/bio-threats').then(r => r.json()).catch(() => null),
    };
    return _bioThreats.promise;
}

function bioThreatModal() {
    let modal = document.getElementById('aw-bio-threat-modal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'aw-bio-threat-modal';
    // aw- prefixed class: spy.js's MutationObserver "OURS" filter ignores it, so opening
    // this modal never triggers another view-hook pass on itself.
    modal.className = 'aw-bio-threat-modal';
    modal.style.cssText = 'display:none;position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.6);align-items:center;justify-content:center;';
    modal.innerHTML = `
        <div style="background:#1a1a1a;border:1px solid #444;border-radius:8px;max-width:420px;width:90%;max-height:70vh;overflow-y:auto;padding:16px;color:#eee;font-family:inherit;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:12px;">
                <strong class="aw-bio-threat-title" style="font-size:14px;"></strong>
                <span class="aw-bio-threat-close" style="cursor:pointer;font-size:20px;line-height:1;padding:0 4px;">&times;</span>
            </div>
            <div class="aw-bio-threat-list" style="font-size:13px;display:flex;flex-direction:column;gap:2px;"></div>
        </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
        if (e.target === modal || e.target.classList.contains('aw-bio-threat-close')) modal.style.display = 'none';
    });
    return modal;
}

function showBioThreatModal(title, players, levelKey, color) {
    const modal = bioThreatModal();
    modal.querySelector('.aw-bio-threat-title').textContent = title;
    const list = modal.querySelector('.aw-bio-threat-list');
    list.innerHTML = players.length
        ? players.map(p => {
            const tag = p.ally_tag ? `[${esc(p.ally_tag)}] ` : '';
            // Say which entries rest on a guessed origin. The game only reveals an origin
            // for a system we can see, so for distant players their biggest planet stands in
            // — right on every case we could check, but still an inference, and a list that
            // hides which rows are inferred invites more trust than it has earned.
            const v = p.vision || {};
            // Say which entries rest on a guessed origin. The game only reveals an origin
            // for a system we can see, so for distant players their biggest planet stands in
            // — right on every case we could check, but still an inference, and a list that
            // hides which rows are inferred invites more trust than it has earned.
            // Not for a player at the whole-map level: where his origin is no longer matters.
            let note = '';
            if (v.estimated && !v.wholeMap) note = `<span title="Origin estimated from their largest planet — the game only shows a real origin for systems you can see" style="color:#888;font-size:10px;margin-left:6px;">~origin</span>`;

            // How far they are from seeing YOUR origin, spelled out per row. The wording —
            // including what biology 25 (the whole map) changes, and why an unscanned player
            // only gets a requirement — lives in utils/bio-reach.js, where it is tested.
            const r = BioReach.describeReach(p);
            const reachColor = { 'whole-map': '#f87171', closing: '#fb923c' }[r.tone];
            const reach = `<span${r.title ? ` title="${esc(r.title)}"` : ''}${reachColor ? ` style="color:${reachColor};"` : ''}>${esc(r.text)}</span>`;

            return `<a href="/Game/Players/Profile/${p.player_id}" style="color:${color};text-decoration:none;display:block;padding:4px 0;border-bottom:1px solid #333;">
                <span style="display:flex;justify-content:space-between;">
                    <span>${tag}${esc(p.name)}${note}</span><span style="font-weight:bold;">${p[levelKey]}</span>
                </span>
                <span style="display:block;color:#9ca3af;font-size:10px;">${reach}</span>
            </a>`;
        }).join('')
        : '<div style="color:#888;">None on record right now.</div>';
    modal.style.display = 'flex';
}

export async function initBioThreatPills() {
    if (!window.location.pathname.toLowerCase().includes('/game/science')) return;
    const sci = SCIENCES.find(s => s.name === 'Biology');
    if (!findScienceRow(sci)) return;

    const data = await getBioThreats();
    // The row may have been re-rendered while the request was in flight (same guard as
    // initSocialHint above).
    const liveRow = findScienceRow(sci);
    if (!liveRow) return;
    const nameCell = liveRow.cells[0];

    let pillBox = nameCell.querySelector('[data-hub-inject="bio-threat-pills"]');
    if (!data || !data.success || data.myBio == null || (!data.confirmedCount && !data.suspectedCount)) {
        if (pillBox) pillBox.remove();
        return;
    }
    if (!pillBox) {
        pillBox = document.createElement('span');
        pillBox.setAttribute('data-hub-inject', 'bio-threat-pills');
        pillBox.style.cssText = 'margin-left:6px;';
        nameCell.appendChild(pillBox);
    }

    let html = '';
    if (data.confirmedCount > 0) {
        html += `<span class="aw-bio-pill-red" style="cursor:pointer;background:#dc2626;color:#fff;border-radius:10px;padding:1px 7px;font-size:10px;font-weight:bold;margin-right:4px;" title="Confirmed biology ${data.confirmedThreshold}+ (yours is ${data.myBio}) — and whose vision reaches your origin">${data.confirmedCount}</span>`;
    }
    if (data.suspectedCount > 0) {
        html += `<span class="aw-bio-pill-yellow" style="cursor:pointer;background:#eab308;color:#1a1a1a;border-radius:10px;padding:1px 7px;font-size:10px;font-weight:bold;" title="Unscanned: science level ${data.suspectedThreshold}+ (yours is ${data.myBio}) — biology could be up to that, not confirmed — and whose vision reaches your origin">${data.suspectedCount}</span>`;
    }
    pillBox.innerHTML = html;

    pillBox.querySelector('.aw-bio-pill-red')?.addEventListener('click', (e) => {
        e.stopPropagation();
        showBioThreatModal(`These players have ${data.confirmedThreshold - data.myBio}+ confirmed biology over your bio (${data.myBio})`, data.confirmed, 'biology', '#f87171');
    });
    pillBox.querySelector('.aw-bio-pill-yellow')?.addEventListener('click', (e) => {
        e.stopPropagation();
        showBioThreatModal(`These players have ${data.suspectedThreshold - data.myBio}+ science over your bio (${data.myBio})`, data.suspected, 'science_level', '#facc15');
    });
}

// ---------------------------------------------------------------
// ECONOMY PRICE-DROP COUNTDOWN — /Game/Science  (issue #139)
// Economy lowers ship prices only at the published breakpoints (0, 4, 7, 10, 14, …); the
// levels in between cost research and change nothing. Under the Economy row's name: the
// next level that actually drops the price, the three prices it drops to, and how long
// that takes at the current rate if Economy is researched from now on. The points come
// from the doc's science table (game-tables.js), so this makes no game request; the
// calculator's own fetch of /Info/ScienceTable stays where it was.
// ---------------------------------------------------------------
export function initEconomyMilestone() {
    if (!window.location.pathname.toLowerCase().includes('/game/science')) return;
    const sci = SCIENCES.find(s => s.name === 'Economy');
    const row = findScienceRow(sci);
    if (!row) return;
    const st = readScienceState(sci);
    if (!st) return;

    const nameCell = row.cells[0];
    let box = nameCell.querySelector('[data-hub-inject="economy-next"]');
    const next = Tables.nextEconomyBreakpoint(st.level);
    if (!next) {
        if (box) box.remove();
        return;
    }
    if (!box) {
        box = document.createElement('div');
        box.setAttribute('data-hub-inject', 'economy-next');
        box.style.cssText = 'font-size:10px;line-height:1.3;color:#888;white-space:normal;margin-top:2px;cursor:help;';
        nameCell.appendChild(box);
    }

    const eta = Research.secondsToLevel(st, Tables.SCIENCE, next.level, st.rate);
    const etaText = st.rate > 0 && Number.isFinite(eta.seconds) ? `~${formatDuration(eta.seconds)}` : 'no research rate';
    const queued = isScienceQueued(row);
    box.innerHTML = `next price drop <span style="color:#ccc;">lvl ${next.level}</span>`
        + ` · D ${next.destroyer} / C ${next.cruiser} / B ${next.battleship} PP`
        + ` · <span style="color:#ccc;">${etaText}</span>`
        + (queued ? ' <span style="color:#6a6;">in queue</span>' : '');

    const after = Tables.nextEconomyBreakpoint(next.level);
    const savedPer10Battleships = (Tables.battleshipCost(st.level) - next.battleship) * 10;
    box.title = `Economy ${st.level}: destroyer ${Tables.destroyerCost(st.level)} / cruiser ${Tables.cruiserCost(st.level)} / battleship ${Tables.battleshipCost(st.level)} PP.`
        + ` Level ${next.level} lowers them to ${next.destroyer} / ${next.cruiser} / ${next.battleship} PP — ${savedPer10Battleships} PP saved per 10 battleships.`
        + ` ${eta.levels} level${eta.levels === 1 ? '' : 's'} to go${st.researching ? ' (current research counted)' : ''} at ${Math.round(st.rate).toLocaleString()} pts/h, assuming Economy is researched next and nothing else is queued before it.`
        + (after ? ` The drop after that is at level ${after.level} (destroyer ${after.destroyer} PP).` : ' It is the last drop: 97 is where the destroyer reaches 1 PP.')
        + (eta.missing.length ? ` No cost data for level(s) ${eta.missing.join(', ')}.` : '');
}

export async function initScienceLevelCalculator() {
    if (!window.location.pathname.toLowerCase().includes('/game/science')) return;
    if (document.getElementById('hub-science-calc')) return;

    // Always render the box first so it's visible even if detection fails —
    // this is how we diagnose mobile (no console there): the box shows what it found.
    const box = document.createElement('div');
    box.id = 'hub-science-calc';
    box.style.cssText = 'box-sizing:border-box;margin:8px 0 0 0;padding:10px 12px;border:1px solid #444;border-radius:6px;background:#1a1a1a;color:#ddd;font-size:13px;width:100%;max-width:520px;';

    // Detect which sciences are present on the page (with their current level).
    const available = SCIENCES
        .map(sci => ({ name: sci.name, sci, state: readScienceState(sci) }))
        .filter(s => s.state);

    if (available.length === 0) {
        // Diagnostic readout, visible on-screen (incl. mobile).
        const tables = document.querySelectorAll('table').length;
        const rows = document.querySelectorAll('table tr').length;
        const firstCells = Array.from(document.querySelectorAll('table tr'))
            .slice(0, 8)
            .map(r => (r.cells && r.cells[0] ? r.cells[0].innerText.trim().slice(0, 18) : '∅'))
            .filter(Boolean);
        box.innerHTML = `
            <div style="font-weight:bold;color:#fff;margin-bottom:6px;">🔬 Research Calculator — no sciences detected</div>
            <div style="color:#c96;font-size:11px;line-height:1.5;">
                tables: ${tables} · rows: ${rows}<br>
                first cells: ${firstCells.length ? esc(firstCells.join(' | ')) : '(none)'}
            </div>`;
        const clk = document.querySelector('[data-clock]');
        ((clk && clk.closest('div')) || document.body || document.documentElement).appendChild(box);
        return;
    }

    const inStyle = 'background:#222;color:#eee;border:1px solid #555;border-radius:4px;padding:4px 6px;';
    box.innerHTML = `
        <div style="font-weight:bold;color:#fff;margin-bottom:8px;">🔬 Research Time Calculator</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <select id="hub-sci-select" style="${inStyle}">
                ${available.map(s => `<option value="${s.name}">${s.name} (lvl ${s.state.level})</option>`).join('')}
            </select>
            <span style="color:#888;">to level</span>
            <input id="hub-sci-target" type="number" min="1" style="width:70px;${inStyle}" placeholder="30">
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:6px;">
            <span style="color:#888;">what if:</span>
            <input id="hub-sci-buildings" type="number" min="0" style="width:110px;${inStyle}" placeholder="+ buildings" title="Extra research buildings — each adds 1 to base growth (before the % bonus).">
            <input id="hub-sci-extra" type="number" min="0" step="any" style="width:90px;${inStyle}" placeholder="+ %" title="Extra % bonus stacked on top of the current one (e.g. artifact/event), applied multiplicatively.">
        </div>
        <div id="hub-sci-result" style="margin-top:8px;color:#aaa;min-height:18px;"></div>
    `;
    // Drop it into the top badge bar (clock / hosting-cycle badges), below those
    // badges, so it shows in the same spot on PC and mobile.
    const clock = document.querySelector('[data-clock]');
    const badgeBar = clock ? clock.closest('div') : null;
    (badgeBar || document.body || document.documentElement).appendChild(box);

    const selEl = box.querySelector('#hub-sci-select');
    const targetEl = box.querySelector('#hub-sci-target');
    const buildingsEl = box.querySelector('#hub-sci-buildings');
    const extraEl = box.querySelector('#hub-sci-extra');
    const resultEl = box.querySelector('#hub-sci-result');

    const compute = async () => {
        const name = selEl.value;
        const sci = SCIENCES.find(s => s.name === name);
        const target = parseInt(targetEl.value, 10);
        const st = sci ? readScienceState(sci) : null;
        if (!st) { resultEl.innerHTML = '<span style="color:#e88;">Could not read current state.</span>'; return; }
        if (isNaN(target)) { resultEl.innerText = ''; return; }
        if (target <= st.level) { resultEl.innerHTML = `<span style="color:#9c9;">Already at level ${st.level}.</span>`; return; }
        if (st.rate <= 0) { resultEl.innerHTML = '<span style="color:#e88;">No research rate detected for this science.</span>'; return; }

        // What-if inputs: extra buildings add to base growth (1 each), extra % stacks
        // multiplicatively on top of the current bonus. With both blank, effRate == the
        // live rate, so the result matches the plain calculation.
        const buildings = parseInt(buildingsEl.value, 10) || 0;
        const extraPct = parseFloat(extraEl.value) || 0;
        const effRate = (st.baseGrowth + buildings) * (1 + st.bonusPct / 100) * (1 + extraPct / 100);
        const modified = buildings !== 0 || extraPct !== 0;
        if (effRate <= 0) { resultEl.innerHTML = '<span style="color:#e88;">Effective rate is zero.</span>'; return; }

        try {
            const url = name === 'Culture' ? '/Info/CultureTable' : '/Info/ScienceTable';
            const table = await getPointsTable(url);

            // Shared with the Economy countdown (research-time.js): the in-progress timer is
            // measured at the CURRENT rate and scaled to the effective one, then every
            // remaining level's points at the effective rate.
            const { seconds: total, missing } = Research.secondsToLevel(st, table, target, effRate);

            const finish = new Date(Date.now() + total * 1000);
            const dateStr = formatLocalDateTime(finish, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
            let html = `<span style="color:#aaa;">Lvl ${st.level} → ${target}:</span> <span style="color:#fff;font-weight:bold;">${formatDuration(total)}</span> <span style="color:#888;">(${dateStr})</span>`;
            html += `<br><span style="color:#666;font-size:11px;">rate ${Math.round(effRate).toLocaleString()}/h${modified ? ` (was ${Math.round(st.rate).toLocaleString()})` : ''}${st.researching ? ' · current research counted' : ''}</span>`;
            if (missing.length) html += `<br><span style="color:#c96;font-size:11px;">No cost data for level(s): ${missing.join(', ')}</span>`;
            resultEl.innerHTML = html;
        } catch (e) {
            resultEl.innerHTML = '<span style="color:#e88;">Failed to load the level cost table.</span>';
        }
    };

    selEl.addEventListener('change', compute);
    targetEl.addEventListener('input', compute);
    buildingsEl.addEventListener('input', compute);
    extraEl.addEventListener('input', compute);
}

function formatDuration(totalSeconds) {
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    
    if (days > 0) {
        return `${days}d ${hours}h`;
    }
    return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}`;
}

export async function initAllianceNewsAlerts() {
    if (!window.location.pathname.toLowerCase().startsWith('/game/news')) return;

    const newsTable = document.querySelector('.table.hover');
    if (!newsTable || newsTable.getAttribute('data-broadcasts-injected') === 'true') return;
    newsTable.setAttribute('data-broadcasts-injected', 'true');

    const newsTableBody = newsTable.querySelector('tbody');
    if (!newsTableBody) return;

    try {
        const res = await fetch('/hub-api/broadcasts');
        const data = await res.json();
        if (!data.success || !data.broadcasts || data.broadcasts.length === 0) return;

        const filterRow = newsTableBody.querySelector('tr.lowlight');

        for (const b of [...data.broadcasts].reverse()) {
            const rowHTML = `
                <tr class="custom-alliance-broadcast-row" style="border-left: 3px solid #1e3a8a; background-color: rgba(121, 53, 14, 0.47);">
                    <td class="msg player-incoming unread" style="vertical-align: top; white-space: nowrap; background-color: rgba(77, 41, 7, 0.85) !important;">
                        ${esc(b.display_time)}
                        <br>
                        <b>(<span>${esc(b.author_name)}</span>)</b>
                    </td>
                    <td class="black text-left" style="vertical-align: top; padding: 6px 12px; background-color: transparent !important;">
                        <!-- message is intentionally NOT escaped: the admin panel labels this
                             field "HTML Tags Supported" and it is written by admins only, who
                             can already change passwords and wipe the database. Everything
                             around it is plain text and is escaped. -->
                        <div><b>${esc(b.title)}</b> ${b.message}</div>
                    </td>
                </tr>
            `;

            if (filterRow) {
                filterRow.insertAdjacentHTML('afterend', rowHTML);
            } else {
                newsTableBody.insertAdjacentHTML('afterbegin', rowHTML);
            }
        }
    } catch (e) {
        console.error("[AWT Extension] Broadcast Injection Failed:", e);
        newsTable.removeAttribute('data-broadcasts-injected');
    }
}

export function initStarbaseTimer() {
    if (!window.location.pathname.toLowerCase().includes('/game/planets/planet/')) return;

    const starbaseRow = document.querySelector('tr[data-spend-to="Starbase"]');
    if (!starbaseRow) return;

    const barContainer = starbaseRow.querySelector('.progress-bar');
    if (!barContainer) return;
    if (barContainer.querySelector('.custom-starbase-timer')) return;

    const lvlCell = starbaseRow.querySelector('.building-lvl-up') || starbaseRow.cells[1];
    const remainCell = starbaseRow.cells[3];
    if (!lvlCell || !remainCell) return;

    const level = parseInt(lvlCell.innerText.trim(), 10);
    const remain = parseInt(remainCell.innerText.trim(), 10);

    if (isNaN(level) || isNaN(remain) || level <= 0 || remain <= 0) return;

    const growthPerHour = level / 5;
    const hoursNeeded = remain / growthPerHour;

    const totalMinutes = Math.round(hoursNeeded * 60);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const mins = totalMinutes % 60;

    let timerText = '±';
    if (days > 0) {
        timerText += `${days}d ${hours}h`;
    } else if (hours > 0) {
        timerText += `${hours}h ${mins}m`;
    } else {
        timerText += `${mins}m`;
    }

    const timerDiv = document.createElement('div');
    timerDiv.className = 'custom-starbase-timer';
    timerDiv.innerText = timerText;

    timerDiv.style.position = 'absolute';
    timerDiv.style.top = '50%';
    timerDiv.style.transform = 'translateY(-50%)';
    timerDiv.style.left = '6px';
    timerDiv.style.zIndex = '10';
    timerDiv.style.color = '#ffffff';
    timerDiv.style.fontFamily = 'monospace';
    timerDiv.style.fontSize = '12px';
    timerDiv.style.fontWeight = 'bold';
    timerDiv.style.whiteSpace = 'nowrap';
    timerDiv.style.pointerEvents = 'none';

    barContainer.style.position = 'relative';
    barContainer.appendChild(timerDiv);
}

// ---------------------------------------------------------------
// PLAYER LEVEL (PL) AUTOGROWTH CALCULATOR (profile page)
// PL grows twice a day (00:00 & 12:00 CET) by a % of current XP.
// Observed rate: +0.3% per update per point of SAD = Speed+Attack+Defence
// (so SAD +4 ≈ +1.2%/upd). factor = SAD * 0.003 per update.
// We just show the ETA to the next level.
// ---------------------------------------------------------------
let _plAggCache = null;

// Build {level: aggregatedXP} from /Info/PlayerLevelTable (cols: Level, XP, Aggregated).
async function getPLAggregatedTable() {
    if (_plAggCache) return _plAggCache;
    const res = await gameFetch('/Info/PlayerLevelTable');
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const map = {};
    doc.querySelectorAll('table tbody tr').forEach(r => {
        const cells = r.querySelectorAll('td');
        if (cells.length >= 3) {
            const lvl = parseInt(cells[0].innerText, 10);
            const agg = parseLocaleNumber(cells[2].innerText);
            if (!isNaN(lvl) && agg > 0) map[lvl] = agg;
        }
    });
    _plAggCache = map;
    return map;
}

// Read a race combat stat (Speed/Attack/Defence) off the profile's race-summary table.
function readRaceStat(label) {
    let val = null;
    document.querySelectorAll('.race-summary tbody td').forEach(td => {
        if (val !== null) return;
        const text = td.innerText.trim();
        if (text.includes(label)) {
            const m = text.match(/([+-]?\d+)\s*$/);
            if (m) val = parseInt(m[1], 10);
        }
    });
    return val;
}

// Count game-calendar noon/midnight boundaries in Europe/Berlin, then resolve the
// target wall clock back to an instant. Fixed 12-hour elapsed intervals drift by an
// hour across DST; noon and midnight themselves are unambiguous in this timezone.
// Display remains browser-local through formatLocalDateTime at the call site.
function nextPLUpdate(updates = 1, now = new Date()) {
    if (!Number.isInteger(updates) || updates < 1 || !Number.isFinite(now.getTime())) return null;
    const formatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    const wallTime = date => {
        const parts = formatter.formatToParts(date);
        const get = type => Number(parts.find(part => part.type === type).value);
        return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    };
    const halfDay = 12 * 3600 * 1000;
    const targetWall = (Math.floor(wallTime(now) / halfDay) + updates) * halfDay;
    let candidate = targetWall;
    // Use the offset at the target date, including when many updates cross a transition.
    for (let attempt = 0; attempt < 4; attempt++) {
        const date = new Date(candidate);
        if (!Number.isFinite(date.getTime())) return null;
        const adjustment = targetWall - wallTime(date);
        if (adjustment === 0) return date;
        candidate += adjustment;
    }
    return null;
}

export async function initProfilePLGrowth() {
    if (!window.location.pathname.toLowerCase().includes('/game/players/profile/')) return;

    // Locate the "Player Level" value cell: "6 - 77% (72 XP)".
    let valCell = null, levelText = '';
    document.querySelectorAll('table tbody tr').forEach(row => {
        if (valCell) return;
        const cells = row.querySelectorAll('th, td');
        if (cells.length >= 2 && cells[0].innerText.includes('Player Level')) {
            valCell = cells[1];
            levelText = cells[1].innerText;
        }
    });
    if (!valCell) return;
    if (valCell.querySelector('.awt-pl-growth')) return;   // idempotent

    const lvlMatch = levelText.match(/(\d+)\s*-\s*(\d+)\s*%/);
    const xpMatch = levelText.match(/([\d.,\s ]+)\s*XP/);
    if (!lvlMatch || !xpMatch) return;

    const currentLevel = parseInt(lvlMatch[1], 10);
    const xpToNext = parseLocaleNumber(xpMatch[1]);
    if (isNaN(currentLevel) || xpToNext <= 0) return;

    // Mark early so the 200ms poller doesn't re-enter while we await.
    const placeholder = document.createElement('div');
    placeholder.className = 'awt-pl-growth';
    placeholder.style.cssText = 'margin-top:4px;font-size:11px;color:#888;';
    placeholder.textContent = '⏳ PL growth…';
    valCell.appendChild(placeholder);

    try {
        const agg = await getPLAggregatedTable();
        const nextLevel = currentLevel + 1;
        const target = agg[nextLevel];
        if (!target) { placeholder.remove(); return; }

        const currentXP = target - xpToNext;

        const speed = readRaceStat('Speed');
        const attack = readRaceStat('Attack');
        const defence = readRaceStat('Defence') ?? readRaceStat('Defense');

        if (speed === null || attack === null || defence === null) {
            placeholder.innerHTML = `<span style="color:#c96;">PL ${currentXP.toLocaleString()} XP — combat stats not visible (need intel)</span>`;
            return;
        }

        // SAD = Speed + Attack + Defence (raw sum, range −12..+12). Growth is linear across
        // the range: −12 → 0% per update, +12 → 2.4% per update (0.1% per SAD point).
        const sad = speed + attack + defence;
        const factor = Math.max(0, (sad + 12) * 0.001);

        if (factor <= 0) {
            placeholder.innerHTML = `<span style="color:#aaa;">PL ${currentXP.toLocaleString()} XP · SAD ${sad >= 0 ? '+' : ''}${sad} — no growth</span>`;
            return;
        }

        // Updates to reach the next level, compounding (1 + factor) per update.
        const updates = Math.ceil(Math.log(target / currentXP) / Math.log(1 + factor));
        // First growth lands at the next update; level-up after `updates` updates.
        const finish = nextPLUpdate(updates);
        if (!finish) { placeholder.remove(); return; }
        const fmtDate = d => formatLocalDateTime(d, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

        placeholder.innerHTML = `<span style="color:#aaa;">PL → lvl ${nextLevel} in </span>`
            + `<b style="color:#fff;">${updates} upd</b> <span style="color:#666;">(${fmtDate(finish)})</span>`;
    } catch (e) {
        console.error('[AWT] PL growth calc failed:', e);
        placeholder.remove();
    }
}

// A .race-summary/.ir-summary table can also appear embedded inside a pinned Player
// Note's expanded body (a member pasting an old intel snapshot into a note, e.g. one
// titled "IR") — confirmed live on player 144's profile: a note by an alliance member
// contained a real <table class="table ir-summary mb-0">, so a document-wide selector
// wrongly concluded the game was showing this player's CURRENT intel and suppressed our
// fallback card entirely, even though the actual top-of-page layout had none. Note bodies
// render inside a `.overflow-auto` scroll container that the game's live top-of-page
// intel tables are never part of, so exclude matches found there. The rule lives in
// intel-freshness.js because player-parser.js must apply the SAME one — it did not, and read
// the note as a fresh capture on every scrape.
const { genuineLiveIntelTables } = globalThis.AWIntelFreshness;

// Hub-tracked additions to a player's profile page: an always-shown login-time heatmap
// ("Activity Log" — Hub-tracked, independent of intel), and, only when the game itself is
// NOT currently showing live intel (no genuine .race-summary/.ir-summary table on the
// page — either never scanned or the scan has expired), a "last known" fallback built
// from whatever the Hub last captured. When the game IS showing live intel, that block is
// skipped entirely — duplicating what the player can already see would just be clutter.
//
// Also hides the "Astro Wars Supporter" promo rows unconditionally (unrelated to intel).
export async function initProfileHubIntel() {
    if (!window.location.pathname.toLowerCase().includes('/game/players/profile/')) return;

    hideSupporterPromo();

    if (document.getElementById('awt-hub-intel-block')) return; // idempotent

    const idMatch = window.location.pathname.match(/\/Profile\/(\d+)/i);
    const playerId = idMatch ? idMatch[1] : null;
    if (!playerId) return;

    // Anchor: the Planets table's own column wrapper exists in every layout variant seen
    // so far (with or without live intel) — insert our block immediately before it, so it
    // lands right after the player-info/intel area and before the planet list.
    const planetsTable = document.querySelector('table.sortable');
    const anchor = planetsTable ? planetsTable.closest('.col-12, .col-lg-6') : null;
    if (!anchor || !anchor.parentNode) return;

    // A partner hub's newest report on this player (docs/peer-sharing.md). Optional: a hub
    // with no partners, or a failed request, just shows our own card as before.
    const partnerIntelReq = fetch(`/hub-api/peers/player/${playerId}/intel`)
        .then(r => (r.ok ? r.json() : null)).then(b => (b && b.intel) || null).catch(() => null);

    let data;
    try {
        const res = await fetch(`/hub-api/intel/player/${playerId}`);
        data = await res.json();
    } catch (err) {
        return;
    }
    if (!data || !data.success || !data.player) return;
    const p = data.player;
    const partnerIntel = await partnerIntelReq;

    const liveTables = genuineLiveIntelTables(document, '.race-summary, .ir-summary');
    const hasLiveIntel = liveTables.length > 0;

    const wrap = document.createElement('div');
    wrap.className = 'col-12';
    wrap.id = 'awt-hub-intel-block';
    wrap.innerHTML = `
        <div class="row">
            <div class="col-12">${buildFleetsCard(data.fleetHistory)}</div>
        </div>
        <div class="row">
            <div class="col-lg-6">${buildActivityLogCard(data.heatmap, data.loginSamples)}</div>
            <div class="col-lg-6">${buildBuildingsCard(p)}</div>
        </div>`;
    anchor.parentNode.insertBefore(wrap, anchor);
    mountFleetsCardExpand(wrap);

    // The column that shows the intel: the game's own when it has some, else the one added
    // below. The action buttons go under it.
    let intelHost = hasLiveIntel ? liveTables[liveTables.length - 1].closest('[class*="col-"]') : null;

    // Without live intel, the game renders the player-info card as a single col-12 instead
    // of its usual col-lg-6 paired with an Intelligence Report column — there is no "top
    // right" slot already waiting for us. Reclaim it: shrink player-info to col-lg-6 (the
    // same width it would already be if the game itself had intel to show) and place the
    // Hub Intel card beside it as the second column, so a profile with no intel on record
    // ends up laid out exactly like one that does, just with X's instead of numbers.
    if (!hasLiveIntel) {
        const playerInfoTable = [...document.querySelectorAll('table.table')]
            .find(t => t.querySelector('tbody tr td')?.textContent?.trim() === 'Local Time');
        const playerInfoCol = playerInfoTable ? playerInfoTable.closest('[class*="col-"]') : null;
        if (playerInfoCol) {
            playerInfoCol.className = 'col-lg-6';
            const intelCol = document.createElement('div');
            intelCol.className = 'col-lg-6';
            intelCol.id = 'awt-hub-intel-col';
            intelCol.innerHTML = buildIntelCard(p, partnerIntel);
            playerInfoCol.insertAdjacentElement('afterend', intelCol);
            intelHost = intelCol;
        }
    }

    mountProfileActions(intelHost || wrap, { ...p, id: playerId }, { hasLiveIntel });
}

function hideSupporterPromo() {
    document.querySelectorAll('table th[colspan="2"]').forEach(th => {
        if (th.textContent.trim() !== 'Astro Wars Supporter') return;
        const headerRow = th.closest('tr');
        if (!headerRow || headerRow.dataset.awtHidden) return;
        const badgeRow = headerRow.nextElementSibling;
        headerRow.style.display = 'none';
        headerRow.dataset.awtHidden = '1';
        if (badgeRow) badgeRow.style.display = 'none';
    });
}

// These all-time counters are stored by UTC hour, without individual event dates.
// Keep each counter attached to its UTC bin, project with the CURRENT local offset,
// then sort by the local clock. Fractional zones keep their :30/:45 bin boundaries.
function localActivityBins(counts, offsetMinutes = -new Date().getTimezoneOffset()) {
    return counts.map((count, utcHour) => {
        const minuteOfDay = ((utcHour * 60 + offsetMinutes) % 1440 + 1440) % 1440;
        const hour = String(Math.floor(minuteOfDay / 60)).padStart(2, '0');
        const minute = String(minuteOfDay % 60).padStart(2, '0');
        return { minuteOfDay, label: `${hour}:${minute}`, count };
    }).sort((a, b) => a.minuteOfDay - b.minuteOfDay);
}

// No last-active line here on purpose — the game's own "Idle" field on this same page
// already says that, more precisely (live seconds/minutes, not our own polling cadence).
function buildActivityLogCard(heatmap, loginSamples) {
    const counts = Array.isArray(heatmap) && heatmap.length === 24 ? heatmap : Array(24).fill(0);
    const max = Math.max(1, ...counts);
    const bins = localActivityBins(counts);
    const bars = bins.map(({ label, count }) => {
        const pct = Math.round((count / max) * 100);
        return `<div title="${label} — ${count} login(s)" style="flex:1;height:${Math.max(pct, 2)}%;background:#22c55e;border-radius:1px 1px 0 0;"></div>`;
    }).join('');

    return `
        <table class="table">
            <thead><tr><th title="Hourly totals use your current timezone offset; past daylight-saving offsets are unavailable."><i class="bi bi-activity"></i> Activity <span style="font-weight:normal;font-size:10px;color:#888;">(local time)</span></th></tr></thead>
            <tbody>
                <tr><td>
                    <div style="display:flex;align-items:flex-end;gap:1px;height:50px;">${bars}</div>
                    <div style="display:flex;justify-content:space-between;font-size:9px;color:#888;margin-top:2px;">
                        <span>${bins[0].label}</span><span>${bins[12].label}</span><span>${bins[23].label}</span>
                    </div>
                    ${buildQuietWindowsSection(loginSamples)}
                </td></tr>
            </tbody>
        </table>`;
}

// Quiet windows over the last 7 days (issue #137), from the raw scan observations the
// profile route returns. login-gaps.js explains what a cell can prove; the short version
// for the tooltip: green = every scan covering this whole hour found the login counter
// unchanged, red = it moved somewhere between the scans that cover it, dark = no scan
// covered it. The bars above are a different thing (when the counter was seen to change,
// by hour, all time) and stay as they were.
function buildQuietWindowsSection(loginSamples) {
    const samples = Array.isArray(loginSamples) ? loginSamples : [];
    const legend = 'Login counter across scans: green = unchanged over the whole hour (away), red = moved between the scans covering it (logged in somewhere inside), dark = not observed. Times are your local time.';
    const head = (right) => `
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:8px;font-size:10px;color:#888;">
            <span title="${legend}" style="cursor:help;border-bottom:1px dotted #555;">Quiet windows · 7 days</span>
            <span>${right}</span>
        </div>`;
    if (samples.length < 2) return head(`not enough scans yet (${samples.length})`);

    const a = LoginGaps.analyze(samples, { now: Date.now(), localTime: true });
    const color = { active: '#ef4444', quiet: '#22c55e', unknown: '#2a2a2a', future: 'transparent' };
    const pad = h => String(h).padStart(2, '0');
    const rows = a.rows.map(r => {
        const label = new Date(r.dayStartUtc).toLocaleDateString(undefined, { weekday: 'short' });
        const cells = r.cells.map((c, h) => {
            const minutes = r.hourDurations ? r.hourDurations[h] / 60000 : 60;
            const note = minutes === 0 ? 'clock change: skipped hour'
                : `${c}${minutes !== 60 ? ` (${minutes} minutes on this date)` : ''}`;
            return `<div title="${esc(label)} ${pad(h)}:00 — ${note}" style="flex:1;height:8px;background:${color[c]};border-radius:1px;"></div>`;
        }).join('');
        return `<div style="display:flex;align-items:center;gap:3px;margin-top:2px;">
            <span style="width:26px;font-size:9px;color:#888;text-align:right;">${esc(label)}</span>
            <div style="display:flex;flex:1;gap:1px;">${cells}</div>
        </div>`;
    }).join('');

    const windows = a.windows.slice(0, 3).map(w => {
        const span = w.hours === 24 ? 'all day' : `${pad(w.startHour)}:00–${pad(w.endHour)}:00`;
        return `<span style="color:#ddd;">${span}</span> <span style="color:#666;">(quiet on ${w.minObserved} observed day${w.minObserved === 1 ? '' : 's'})</span>`;
    });
    const windowsLine = windows.length
        ? `Best windows: ${windows.join(' · ')}`
        : 'No hour quiet on 2+ observed days yet';

    let quietLine = '';
    const q = a.quietSince;
    if (q && q.unchangedScans > 0) {
        const hours = Math.round(q.confirmedQuietMs / LoginGaps.HOUR);
        const span = hours >= 48 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours}h`;
        quietLine = `<div style="font-size:10px;color:#888;margin-top:2px;">No login change across the last ${q.unchangedScans} scan${q.unchangedScans === 1 ? '' : 's'} (${span})</div>`;
    }

    return head(`${a.sampleCount} scan${a.sampleCount === 1 ? '' : 's'} · ${Math.round(a.coverage * 100)}% of hours observed`)
        + `<div style="margin-top:4px;">${rows}</div>`
        + `<div style="font-size:10px;color:#aaa;margin-top:5px;">${windowsLine}</div>`
        + quietLine;
}

// Total, average and max per planet (issue #119) — the same Sum/Avg reading the game's own
// Planets → Buildings tab gives for your OWN planets, here for someone else's, plus a Max
// column the game's own Statistics history record carries right alongside the totals
// (maxFarm/maxFactory/maxLab/maxCybernet, next to farms/factories/labs/cybernets — see
// player-parser.js's scrapePlayer) but the hub wasn't reading until now.
//
// The denominator is the profile page's own planet count (total_planets: public, complete,
// refreshed on every profile scrape), falling back to the planets the hub happens to have
// scanned. The numerator is the Statistics-page total, which the game itself reports up to
// four days behind — so the average is "recent buildings over current planets" and is
// labelled as such.
const BUILDING_ROWS = [
    ['Farms', 'total_farms', 'max_farms'],
    ['Factories', 'total_factories', 'max_factories'],
    ['Cybernetics', 'total_cybernetics', 'max_cybernetics'],
    ['Labs', 'total_labs', 'max_labs'],
];

function buildBuildingsCard(p) {
    const planets = Number(p.total_planets) || Number(p.planet_count) || 0;
    const num = v => Number(v) || 0;
    const avg = total => (planets > 0 ? (num(total) / planets).toFixed(1) : '—');
    // max is nullable (unlike total, which defaults to 0): an unscraped/empty stats record
    // must read as "unknown", never as a real "biggest planet has 0 of these".
    const max = v => (v == null ? '—' : num(v));
    const row = (label, val, maxVal, strong) => `<tr${strong ? ' style="font-weight:bold;"' : ''}><td>${esc(label)}</td><td class="lowlight">${num(val)}</td><td class="lowlight">${avg(val)}</td><td class="lowlight">${max(maxVal)}</td></tr>`;
    const all = BUILDING_ROWS.reduce((sum, [, field]) => sum + num(p[field]), 0);
    // The disclaimer is about the GAME's own Statistics page, not our scrape timing: it
    // reports building counts up to ~4 days behind live, so even a scrape taken this
    // second would still show old numbers. stats_scraped_at (when the Hub itself last
    // captured this) is real but secondary info — a hover tooltip, not the headline.
    const scrapedTitle = p.stats_scraped_at
        ? ` title="Hub last scraped this: ${esc(formatSqliteUtc(p.stats_scraped_at))}"`
        : '';
    const avgTitle = planets > 0
        ? `Total ÷ ${planets} planet${planets === 1 ? '' : 's'} (planet count from the profile page)`
        : 'No planet count on record yet';
    return `
        <table class="table">
            <thead>
                <tr${scrapedTitle}><th colspan="4"><i class="bi bi-building"></i> Buildings <span style="font-weight:normal;font-size:10px;color:#c96;">(4 day old data)</span></th></tr>
                <tr style="font-size:11px;"><th></th><th>Total</th><th title="${esc(avgTitle)}">Avg / planet${planets > 0 ? ` <span style="font-weight:normal;color:#888;">(${planets})</span>` : ''}</th><th title="Highest single-planet count for this building type">Max</th></tr>
            </thead>
            <tbody>
                ${BUILDING_ROWS.map(([label, field, maxField]) => row(label, p[field], p[maxField], false)).join('')}
                ${row('All buildings', all, null, true)}
            </tbody>
        </table>`;
}

// Fleets card (2026-09-20, war-tool groundwork; revised same day to a 5-day sighting
// history instead of a single current-state row): one row per sighting from
// fleetsRepo.getFleetSightingHistory — 'rankings' (StrongestFleet, at the planet the
// ranking prints), 'battle_report' (linked to the actual report, same as the
// !lastseen Discord command), or 'vision' (a live system-map sighting, no link — there is
// no per-sighting page to link to). Newest first, already sorted server-side; only the
// first 5 rows show by default, with a "Show N more" link revealing the rest, since the
// history can hold several days' worth of sightings. Ranking pages (both StrongestFleet
// and BestGuarded) only actually change once a day, at midnight CET — a "Fleet ranking
// seen" timestamp minutes old does not mean the underlying data is any fresher than the
// last daily tick, only that someone happened to reload the ranking page since then.
function fleetAgeLabel(iso) {
    if (!iso) return '—';
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return '—';
    const mins = Math.floor(ms / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 48) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
}
function fleetLocationCell(entry) {
    if (entry.system_id == null) return `<span class="lowlight" title="No location on record">—</span>`;
    const name = entry.system_name ? `${esc(entry.system_name)} ` : '';
    // The home fallback can know the system without knowing the planet.
    const planet = entry.planet_index == null ? '' : `#${entry.planet_index}`;
    const label = `[${entry.system_id}] ${name}${planet}`.trim();
    // A rankings entry from before the ranking printed planets has no location of its own
    // -- this is the player's registered home planet instead, offered
    // because a plausible location plus the Last Seen column beats a bare dash, but marked
    // so it's never mistaken for a live sighting.
    const suffix = entry.location_confirmed === false ? ` <span class="lowlight" title="Not confirmed live — this is the registered home ${entry.planet_index == null ? 'system' : 'planet'}, shown as a best guess">(home base)</span>` : '';
    return `<a href="/Game/Map/SolarSystem/${entry.system_id}">${label}</a>${suffix}`;
}
function fleetSourceCell(entry) {
    if (entry.source === 'battle_report') return `<a href="/About/BattleReport/${entry.source_id}">Battle ${entry.source_id}</a>`;
    if (entry.source === 'vision') return 'From vision';
    return 'From rankings';
}
function buildFleetsCard(history) {
    if (!history || history.length === 0) {
        return `
        <table class="table">
            <thead><tr><th><i class="bi bi-rocket"></i> Fleets</th></tr></thead>
            <tbody><tr><td class="lowlight">No fleet sightings on record in the last 5 days.</td></tr></tbody>
        </table>`;
    }

    const buildRow = (entry, hidden) => `
        <tr${hidden ? ' class="awt-fleet-extra" style="display:none;"' : ''}>
            <td>${fleetLocationCell(entry)}</td>
            <td class="lowlight" style="font-weight:bold;">${(entry.cv || 0).toLocaleString()}</td>
            <td class="lowlight">${entry.destroyers ?? 0} / ${entry.cruisers ?? 0} / ${entry.battleships ?? 0}</td>
            <td class="lowlight">${entry.transports ?? '—'} / ${entry.colony_ships ?? '—'}</td>
            <td class="lowlight" title="${esc(formatSqliteUtc(entry.seen_at))}">${fleetAgeLabel(entry.seen_at)}</td>
            <td class="lowlight">${fleetSourceCell(entry)}</td>
        </tr>`;

    const visible = history.slice(0, 5);
    const extra = history.slice(5);
    const rows = visible.map(e => buildRow(e, false)).join('') + extra.map(e => buildRow(e, true)).join('');
    const moreRow = extra.length
        ? `<tr class="awt-fleet-more-row"><td colspan="6" style="text-align:center;"><a href="#" class="awt-fleet-more-link">Show ${extra.length} more</a></td></tr>`
        : '';

    return `
        <table class="table">
            <thead>
                <tr><th colspan="6"><i class="bi bi-rocket"></i> Fleets <span style="font-weight:normal;font-size:10px;color:#888;">(last 5 days — rankings, battle reports &amp; system vision)</span></th></tr>
                <tr style="font-size:11px;"><th>Location</th><th>CV</th><th>DS/CR/BS</th><th>TR/CS</th><th>Last seen</th><th>Source</th></tr>
            </thead>
            <tbody>${rows}${moreRow}</tbody>
        </table>`;
}
// Separate mount step (same convention as mountManualIntelEntry below)
// since the "Show more" toggle needs a real event listener, not an inline handler, once
// buildFleetsCard's string has already been inserted via innerHTML.
function mountFleetsCardExpand(wrap) {
    const link = wrap.querySelector('.awt-fleet-more-link');
    if (!link) return;
    link.addEventListener('click', (e) => {
        e.preventDefault();
        wrap.querySelectorAll('.awt-fleet-extra').forEach(tr => { tr.style.display = ''; });
        wrap.querySelector('.awt-fleet-more-row')?.remove();
    });
}

// Dispatches between the two shapes a player's row of intel columns can be in when this
// page has no live intel of its own to show: has_intel=1 means every column below was
// actually captured at some point (buildStaleIntelCard shows the real last-known values);
// has_intel=0 means the hub has never had vision on this player at all — the table still
// renders, with an "X" in every cell, so its absence never reads as "definitely zero" and
// its presence always tells a member at a glance whether the hub has ANY read on this
// player, without needing to check a separate signal.
// Only reached when the game shows no live Intelligence Report: live intel is always the
// newest, so a partner's report never replaces it. Here the newer of ours and the newest
// partner report is shown, the other one named underneath. A partner's report is display
// only — it is never written to our players table, so battle maths keep using our own.
function buildIntelCard(p, partner = null) {
    const ourAt = p.has_intel ? (p.intel_updated_at || '') : null;
    if (partner && partner.data && (ourAt === null || partner.intelAt > ourAt)) {
        const shown = { ...partner.data, intel_source: `partner hub ${esc(partner.sourceName)}`, intel_entered_by: null, intel_updated_at: partner.intelAt };
        return buildStaleIntelCard(shown) + (ourAt !== null ? olderIntelNote('Our own report', ourAt) : '');
    }
    if (!p.has_intel) return buildNoIntelCard();
    return buildStaleIntelCard(p) + (partner ? olderIntelNote(`${partner.sourceName}'s report`, partner.intelAt) : '');
}

function olderIntelNote(what, at) {
    return `<div style="font-size:11px;color:#888;margin:-6px 0 10px;">Older: ${esc(what)} from ${esc(formatSqliteUtc(at, undefined, 'unknown date'))}</div>`;
}

// Mirrors the game's own Intelligence Report field order exactly, so a member who knows
// that table can read this one the same way. No Eco Bonus row: the real table doesn't
// have one either — that field lives elsewhere in the hub, not here.
const IR_ROW_LABELS = ['Biology', 'Economy', 'Energy', 'Mathematics', 'Physics', 'Social', 'Trade Revenue', 'Artefact'];

// Mirrors the game's own Race Summary grid: two traits per row, Defence alone in the last
// row (the game leaves that cell's partner empty too — there is no 8th trait to pair it
// with). `pct` is the TRAIT_PCT key, NOT the same spelling as the race_* column for
// growth/culture/production/speed — only defense/defence differ, but keeping every trait
// explicit here avoids relying on a naming coincidence for the rest.
const RACE_TRAITS = [
    { label: 'Growth', field: 'race_growth', pct: 'growth' },
    { label: 'Science', field: 'race_science', pct: 'science' },
    { label: 'Culture', field: 'race_culture', pct: 'culture' },
    { label: 'Production', field: 'race_production', pct: 'production' },
    { label: 'Speed', field: 'race_speed', pct: 'speed' },
    { label: 'Attack', field: 'race_attack', pct: 'attack' },
    { label: 'Defence', field: 'race_defense', pct: 'defence' },
];
// Trader and Start Up Lab are the other two picks — toggles with a fixed point cost rather
// than scalable traits (docs/game-rules.md). The game prints a taken one as a plain
// "Trader +6" with no percentage, as the FIRST cell of the grid, and omits it entirely when
// it was not taken; everything else then flows on two per row.
//
// This card did not render them until 2026-09-23, which was the other half of the manual
// form's missing checkboxes: even once a member could enter "Ikki is a trader", the card
// they were looking at could not show it back, so a correct entry would have looked like it
// had not saved.
const RACE_TOGGLES = [
    { label: 'Trader', field: 'race_trader' },
    { label: 'Start Up Lab', field: 'race_sul' },
];

// The grid the game draws: taken toggles first, then the seven traits, two cells per row.
// With nothing taken that is seven cells and the last partner is empty, exactly as before.
function raceGridRows(values, cellFn, toggleCellFn) {
    const cells = [];
    for (const toggle of RACE_TOGGLES) {
        if (values && Number(values[toggle.field]) > 0) cells.push(toggleCellFn(toggle, values[toggle.field]));
    }
    for (const trait of RACE_TRAITS) cells.push(cellFn(trait, values && values[trait.field]));
    const rows = [];
    for (let i = 0; i < cells.length; i += 2) rows.push([cells[i], cells[i + 1] ?? null]);
    return rows;
}

// "-32% Growth -4" — the game's own format: percent first (its own sign), trait name,
// then the raw per-level value (also signed, including +0).
function raceCellKnown(trait, value) {
    const v = value || 0;
    const pct = Math.round(v * TRAIT_PCT[trait.pct] * 100);
    return `${pct >= 0 ? '+' : ''}${pct}% ${trait.label} ${v >= 0 ? '+' : ''}${v}`;
}

function raceCellUnknown(trait) {
    return `${trait.label}: X`;
}

function buildIrTable(caption, rows) {
    return `
        <table class="table">
            <thead><tr><th colspan="2"><i class="bi bi-clock-history"></i> Hub Intel <span style="font-weight:normal;font-size:11px;${caption.color ? `color:${caption.color};` : ''}">${caption.text}</span></th></tr></thead>
            <tbody>${rows}</tbody>
        </table>`;
}

// A taken toggle prints as the game prints it: name and cost, no percentage, because there
// is no per-level rate to derive one from.
function raceToggleCellKnown(toggle, value) {
    const v = Number(value) || 0;
    return `${toggle.label} ${v >= 0 ? '+' : ''}${v}`;
}

// The no-intel card lists every trait as unknown; a toggle cannot be listed that way,
// because "not shown" and "not taken" look identical on the game's own page and inventing
// an "X" row for one would claim knowledge the hub does not have.
function buildRaceTable(cellFn, values, toggleCellFn = raceToggleCellKnown) {
    const rows = raceGridRows(values, cellFn, toggleCellFn).map(([a, b]) => `
        <tr>
            <td>${esc(a)}</td>
            <td>${b == null ? '' : esc(b)}</td>
        </tr>`).join('');
    return `
        <table class="table mb-2">
            <thead><tr><th colspan="2">Race Summary</th></tr></thead>
            <tbody>${rows}</tbody>
        </table>`;
}

function buildNoIntelCard() {
    const row = (label) => `<tr><td>${esc(label)}</td><td class="lowlight">X</td></tr>`;
    return buildIrTable({ text: '(no intel on record)', color: '#888' }, IR_ROW_LABELS.map(row).join(''))
        + buildRaceTable(raceCellUnknown, null);
}

// Second-hand intel must never read as our own. Where a real capture says "last known", an
// entry typed from an ally's screenshot says so instead, and names the source — the values
// sit in the same columns and feed the same threat and battle calculations, so the label is
// the only thing telling a reader which kind they are looking at.
function intelCardCaption(p) {
    const updatedAt = formatSqliteUtc(p.intel_updated_at, undefined, 'unknown date');
    if (p.intel_source) {
        const who = p.intel_entered_by ? `, entered by ${p.intel_entered_by}` : '';
        return {
            text: `(not our capture — from ${p.intel_source}${who}; recorded ${updatedAt})`,
            color: '#7cc',
        };
    }
    return { text: `(last known — as of ${updatedAt}, not currently visible in-game)`, color: '#c96' };
}

function buildStaleIntelCard(p) {
    const row = (label, val) => `<tr><td>${esc(label)}</td><td class="lowlight">${esc(val)}</td></tr>`;
    const irRows = [
        row('Biology', p.biology || 0),
        row('Economy', p.economy || 0),
        row('Energy', p.energy || 0),
        row('Mathematics', p.mathematics || 0),
        row('Physics', p.physics || 0),
        row('Social', p.social || 0),
        row('Trade Revenue', `+${p.trade_revenue || 0}%`),
        row('Artefact', p.artefact || 'N/A'),
    ].join('');

    return buildIrTable(intelCardCaption(p), irRows) + buildRaceTable(raceCellKnown, p);
}

// The buttons under the intel card, styled and laid out like the game's own button row under
// the player card (a table cell with .bg-black and .btn .btn-md). What they open goes below
// the row, so the values on record stay readable while a form or a list is open.
function mountProfileActions(container, player, { hasLiveIntel }) {
    const row = document.createElement('table');
    row.className = 'table mb-2';
    row.id = 'awt-profile-actions';
    row.innerHTML = '<tbody><tr><td class="bg-black"></td></tr></tbody>';
    const cell = row.querySelector('td');
    const panels = document.createElement('div');
    container.append(row, panels);

    // Only where the hub has no live view of its own: with the game's real Intelligence
    // Report on screen there is nothing to type in, and offering to overwrite a live capture
    // with a hand-typed one would be a way to make good data worse.
    if (!hasLiveIntel) mountManualIntelEntry(cell, panels, player);
    mountOldNames(cell, panels, player);
}

function profileActionButton(cell, className, icon, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `btn btn-md ${className} mt-1`;
    button.innerHTML = `<i class="bi ${icon}"></i> ${esc(label)}`;
    // The game separates its own buttons with the whitespace between the links.
    if (cell.children.length) cell.append(' ');
    cell.append(button);
    return button;
}

// Past names from the game's History page (one game request, only when the member taps), and
// the names members entered by hand, from the hub. The two load separately: either one failing
// leaves the other usable. Once the History page has been read, the button just shows or hides
// the panel.
function mountOldNames(cell, panels, player) {
    const { parseStarts, oldNames } = globalThis.AWPlayerHistory;
    const button = profileActionButton(cell, 'btn-primary', 'bi-clock-history', 'Old names');
    const panel = document.createElement('div');
    panel.id = 'awt-old-names';
    panel.hidden = true;
    panel.innerHTML = '<div></div><div></div>';
    const [history, known] = panel.children;
    panels.append(panel);
    const knownUrl = `/hub-api/intel/player/${player.id}/known-names`;
    let historyRead = false, knownRead = false;

    async function loadHistory() {
        history.innerHTML = buildOldNamesTable(null, 'Loading…');
        try {
            const res = await gameFetch(`/Game/Players/History/${player.id}`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const starts = parseStarts(new DOMParser().parseFromString(await res.text(), 'text/html'));
            if (!starts) throw new Error('not a History page');
            // The page's own heading is the newest name there is; the hub's copy can lag a rename.
            const heading = document.querySelector(`th a[href="/Game/Players/Profile/${player.id}"]`);
            history.innerHTML = buildOldNamesTable(oldNames(starts, heading?.textContent || player.name), 'No other names.');
            historyRead = true;
        } catch (err) {
            history.innerHTML = buildOldNamesTable(null, `Could not read the History page (${err.message}). Tap Old names to retry.`);
        }
    }

    // One call for list, add and remove: each answers with the list as it now stands.
    async function callKnown(url, init) {
        const res = await fetch(url, init);
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body.success) throw new Error(body.error || `HTTP ${res.status}`);
        return body.names;
    }

    async function loadKnown() {
        try {
            known.innerHTML = buildKnownNamesTable(await callKnown(knownUrl, { cache: 'no-store' }));
            knownRead = true;
        } catch (err) {
            known.innerHTML = `<div class="small mb-2">${esc(`Could not load known names (${err.message}).`)}</div>`;
        }
    }

    // Redraws on success. On failure the server's reason is shown and what was typed is kept.
    async function changeKnown(control, url, init) {
        control.disabled = true;
        try {
            known.innerHTML = buildKnownNamesTable(await callKnown(url, init));
        } catch (err) {
            known.querySelector('[data-kn-status]').textContent = err.message;
            control.disabled = false;
        }
    }

    known.addEventListener('submit', event => {
        event.preventDefault();
        changeKnown(event.target.querySelector('button'), knownUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: event.target.querySelector('input').value }),
        });
    });
    known.addEventListener('click', event => {
        const remove = event.target.closest('[data-kn-remove]');
        if (remove) changeKnown(remove, `${knownUrl}/${remove.dataset.knRemove}`, { method: 'DELETE' });
    });

    button.addEventListener('click', async () => {
        if (historyRead && knownRead) { panel.hidden = !panel.hidden; return; }
        button.disabled = true;
        panel.hidden = false;
        await Promise.all([historyRead || loadHistory(), knownRead || loadKnown()]);
        button.disabled = false;
    });
}

function buildOldNamesTable(names, message) {
    const rows = names && names.length
        ? names.map(({ name, uses }) => `<tr><td>${esc(name)}</td><td class="lowlight">${
            uses.map(u => esc([u.round, u.date && `(${u.date})`].filter(Boolean).join(' '))).join('<br>')}</td></tr>`).join('')
        : `<tr><td colspan="2" class="lowlight">${esc(message)}</td></tr>`;
    return `
        <table class="table mb-2">
            <thead><tr><th colspan="2"><i class="bi bi-clock-history"></i> Old names</th></tr></thead>
            <tbody>${rows}</tbody>
        </table>`;
}

function buildKnownNamesTable(names) {
    const rows = names.map(n => `<tr><td>${esc(n.name)}</td><td class="lowlight">${n.addedBy ? `added by ${esc(n.addedBy)}` : ''}${
        n.canRemove ? ` <button type="button" class="btn btn-sm btn-danger ms-1" data-kn-remove="${Number(n.id)}" title="Remove this name" aria-label="Remove ${esc(n.name)}"><i class="bi bi-x-lg"></i> Remove</button>` : ''}</td></tr>`).join('');
    return `
        <table class="table mb-2">
            <thead><tr><th colspan="2"><i class="bi bi-person-badge"></i> Other known names</th></tr></thead>
            <tbody>${rows}
                <tr><td colspan="2" class="bg-black">
                    <form class="d-flex gap-2">
                        <input type="text" class="form-control" maxlength="50" placeholder="Other name" aria-label="Other known name" autocomplete="off">
                        <button type="submit" class="btn btn-md btn-success">Add</button>
                    </form>
                    <div class="small" data-kn-status role="status"></div>
                </td></tr>
            </tbody>
        </table>`;
}

function mountManualIntelEntry(cell, host, player) {
    const { buildManualIntelFormHtml, readManualIntelForm, racePointTotal } = globalThis.AWManualIntelForm;
    const toggle = profileActionButton(cell, 'btn-success', 'bi-pencil', 'Enter intel manually');

    toggle.addEventListener('click', () => {
        if (host.querySelector('.aw-manual-intel')) return;
        host.insertAdjacentHTML('beforeend', buildManualIntelFormHtml(player));
        const form = host.querySelector('.aw-manual-intel');
        const status = form.querySelector('[data-mi-status]');

        // The game's own rule is that the seven picks plus the toggles' costs sum to zero
        // (docs/game-rules.md). Showing the running total while typing turns a misread digit
        // into something visible at entry time instead of something discovered in a battle.
        // A hint, never a gate: a patch could change a cost, and refusing to record real
        // intel because this file is out of date would be the worse failure.
        const totalLine = form.querySelector('[data-mi-race-total]');
        const refreshTotal = () => {
            if (!totalLine) return;
            const total = racePointTotal(readManualIntelForm(form, player.id));
            totalLine.textContent = total === 0
                ? 'Race points: 0 ✓ (the seven picks plus Trader/SUL costs balance)'
                : `Race points: ${total > 0 ? '+' : ''}${total} — the game only issues races that sum to 0, so something here is misread`;
            totalLine.style.color = total === 0 ? '#4ade80' : '#fbbf24';
        };
        form.addEventListener('input', refreshTotal);
        form.addEventListener('change', refreshTotal);
        refreshTotal();

        form.querySelector('[data-mi-action="cancel"]').addEventListener('click', () => form.remove());
        form.querySelector('[data-mi-action="save"]').addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            status.textContent = 'Saving…';
            try {
                const res = await fetch('/hub-api/intel/manual', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(readManualIntelForm(form, player.id)),
                });
                const body = await res.json().catch(() => ({}));
                if (!res.ok || !body.success) {
                    // The server's message names the offending field; showing it verbatim is
                    // more use than a generic failure, since every rejection here is a typo.
                    status.textContent = body.error || `Failed (HTTP ${res.status})`;
                    btn.disabled = false;
                    return;
                }
                status.textContent = 'Saved — reloading…';
                window.location.reload();
            } catch (err) {
                status.textContent = `Failed: ${err.message}`;
                btn.disabled = false;
            }
        });
    });
}

(function() {
    console.log("[Hub Debug] page-injections.js has loaded on this page.");

    // Look at both the local path and the dashboard query param to support all proxy/iframe layouts
    const urlParams = new URLSearchParams(window.location.search);
    const combinedPath = window.location.pathname + (urlParams.get('p') || '');
    
    console.log(`[Hub Debug] Evaluating current execution path: "${combinedPath}"`);

    const allianceMatch = combinedPath.match(/\/Game\/Alliance\/Profile\/(\d+)/);
    
    if (allianceMatch) {
        const allianceId = allianceMatch[1];
        console.log(`[Hub Debug] Target Alliance detected. ID parsed: ${allianceId}`);
        
        // Execute targeting modification once DOM structures are parsed
        const injectIntelBadges = () => {
            // FIXED: Path changed to /hub-api to match mounting layout in server.js
            fetch(`/hub-api/alliance-intel/${allianceId}`)
                .then(res => {
                    if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
                    return res.json();
                })
                .then(trackedPlayerIds => {
                    console.log("[Hub Debug] Server returned tracked IDs:", trackedPlayerIds);

                    if (!Array.isArray(trackedPlayerIds) || trackedPlayerIds.length === 0) {
                        console.log("[Hub Debug] No intelligence dossiers found for this alliance in the DB.");
                        return;
                    }

                    const playerLinks = document.querySelectorAll('a[href^="/Game/Players/Profile/"]');
                    console.log(`[Hub Debug] Found ${playerLinks.length} player profile links on the page.`);

                    playerLinks.forEach(link => {
                        const href = link.getAttribute('href');
                        const playerMatch = href.match(/\/Game\/Players\/Profile\/(\d+)/);
                        
                        if (playerMatch) {
                            const playerId = playerMatch[1];
                            
                            // Loose comparison (String matching) to protect against SQLite type discrepancies
                            const isTracked = trackedPlayerIds.some(id => String(id) === String(playerId));
                            
                            if (isTracked) {
                                console.log(`[Hub Debug] Injecting tracker icon for player ID: ${playerId}`);
                                
                                // Prevent duplicating icons if script executes multiple times
                                if (link.nextSibling && link.nextSibling.classList && link.nextSibling.classList.contains('aw-intel-badge')) {
                                    return; 
                                }

                                const intelIcon = document.createElement('i');
                                intelIcon.className = 'bi bi-eye-fill text-success ms-1 aw-intel-badge';
                                intelIcon.style.fontSize = '0.85em';
                                intelIcon.style.verticalAlign = 'middle';
                                intelIcon.title = 'Tactical Intel Synced';
                                
                                link.parentNode.insertBefore(intelIcon, link.nextSibling);
                            }
                        }
                    });
                })
                .catch(err => console.error('[Hub Error] Failed to parse player intel mappings:', err));
        };

        // Run immediately if DOM is ready, otherwise wait for load
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', injectIntelBadges);
        } else {
            injectIntelBadges();
        }
    } else {
        console.log("[Hub Debug] Path did not match alliance profile criteria. Injections skipped.");
    }
})();

export function initScienceTimers() {
    if (!window.location.pathname.toLowerCase().includes('/game/science')) return;

    const queueClasses = ['bi-1-circle', 'bi-2-circle', 'bi-3-circle', 'bi-repeat'];
    const queuedItems = [];

    // 1. Find and sort queued sciences by their exact execution order
    queueClasses.forEach(cls => {
        const icon = document.querySelector(`.${cls}`);
        if (icon) {
            const row = icon.closest('tr');
            if (row && row.cells[4] && row.cells[5]) {
                const iconsInRow = Array.from(row.cells[5].querySelectorAll('i'));
                const index = iconsInRow.indexOf(icon);
                const timersInRow = Array.from(row.cells[4].querySelectorAll('.timer'));
                const timerEl = timersInRow[index];
                
                if (timerEl) {
                    const seconds = parseInt(timerEl.getAttribute('data-value'), 10) || 0;
                    queuedItems.push({
                        className: cls,
                        timerEl: timerEl,
                        seconds: seconds
                    });
                }
            }
        }
    });

    // 2. Compute cumulative times and inject timestamps right next to the native timers
    let cumulativeSeconds = 0;

    queuedItems.forEach(item => {
        cumulativeSeconds += item.seconds;

        const finishDate = new Date(Date.now() + cumulativeSeconds * 1000);
        const dateStr = formatLocalDateTime(finishDate, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

        // Idempotency: Check if the badge is already there so we don't stack duplicates
        let dateSpan = item.timerEl.nextElementSibling;
        if (!dateSpan || !dateSpan.classList.contains('custom-science-date')) {
            dateSpan = document.createElement('span');
            dateSpan.className = 'custom-science-date ms-2';
            dateSpan.style.cssText = 'color: #888; font-size: 11px; font-weight: normal;';
            item.timerEl.parentNode.insertBefore(dateSpan, item.timerEl.nextSibling);
        }
        
        dateSpan.innerText = `(${dateStr})`;
    });
}

// ---------------------------------------------------------------
// AUTO PRODUCE FINISH DATES — /Game/Planets/Planet/{id}
// Same idea as initScienceTimers above: the "Auto Produce" table's own "Remain" timer
// gives only the DURATION of each queued item (not already including the wait for
// earlier items in the same queue — confirmed the same way science's queue works), so a
// second/third queued item's real finish time is the cumulative sum of every timer above
// it plus its own, not just its own value read in isolation.
// ---------------------------------------------------------------
export function initAutoProduceFinishDates() {
    if (!window.location.pathname.toLowerCase().includes('/game/planets/planet/')) return;

    const rows = document.querySelectorAll('tr[data-auto-produce]');
    let cumulativeSeconds = 0;

    rows.forEach(row => {
        const timerEl = row.querySelector('.timer[data-value]');
        if (!timerEl) return;

        const seconds = parseInt(timerEl.getAttribute('data-value'), 10) || 0;
        cumulativeSeconds += seconds;

        const finishDate = new Date(Date.now() + cumulativeSeconds * 1000);
        const dateStr = formatLocalDateTime(finishDate, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

        // Idempotency: reuse the badge already there instead of stacking duplicates.
        let dateSpan = timerEl.nextElementSibling;
        if (!dateSpan || !dateSpan.classList.contains('custom-autoproduce-date')) {
            dateSpan = document.createElement('span');
            dateSpan.className = 'custom-autoproduce-date ms-2';
            dateSpan.style.cssText = 'color: #888; font-size: 11px; font-weight: normal;';
            timerEl.parentNode.insertBefore(dateSpan, timerEl.nextSibling);
        }

        dateSpan.innerText = `(${dateStr})`;
    });
}

// ---------------------------------------------------------------
// FLEET ARRIVAL COUNTDOWN — /Game/Fleets
// The "Estimated Arrival" cell shows an absolute local time like "04:28:17 - Jul 16".
// Append the time REMAINING from now, e.g. " | 26m", " | 4h 28m", " | 2d 1h 30m" — counted
// down to the actual landing tick (2026-09-03 fix), not the raw nominal ETA: fleets only
// land on the Fleet hosting cycle's own 2-minute tick, so a fleet nominally due at :36:39
// really lands at the next :38:00-style boundary, not a few seconds early.
// Pure client-side, viewer-local (the game already renders the arrival in local time).
// ---------------------------------------------------------------
const _FLEET_MONTHS = { jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11 };
// "04:28:17 - Jul 16" -> a local Date (this year, or next year if it'd otherwise be well past).
// Month word matched as [A-Za-z]+ (not a hardcoded {3}) and looked up by its first 3
// letters — confirmed live (2026-09-03) the game renders September as "Sept", 4 letters,
// not the 3-letter "Sep" every other month uses, and a strict {3} silently matched nothing.
function parseFleetArrival(text) {
    const m = (text || '').match(/(\d{1,2}):(\d{2}):(\d{2})\s*-\s*([A-Za-z]+)\s+(\d{1,2})/);
    if (!m) return null;
    const mo = _FLEET_MONTHS[m[4].toLowerCase().slice(0, 3)];
    if (mo == null) return null;
    const now = new Date();
    let d = new Date(now.getFullYear(), mo, +m[5], +m[1], +m[2], +m[3]);
    if (d.getTime() - now.getTime() < -2 * 86400 * 1000) d = new Date(now.getFullYear() + 1, mo, +m[5], +m[1], +m[2], +m[3]);
    return d;
}
// Prefer the immutable source instant, including the repeated hour at a DST rollback.
// A present but invalid source must not fall back to guessing from the display text.
function readFleetArrival(cell) {
    const timestamp = readUtcTimestamp(cell);
    return timestamp === undefined ? parseFleetArrival(cell.textContent) : timestamp;
}
function fmtFleetRemaining(ms) {
    if (ms <= 0) return 'arrived';
    let s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400); s -= d * 86400;
    const h = Math.floor(s / 3600); s -= h * 3600;
    const mn = Math.floor(s / 60);
    if (d > 0) return `${d}d ${h}h ${mn}m`;
    if (h > 0) return `${h}h ${mn}m`;
    return `${mn}m`;
}
export function initFleetTimers() {
    if (!window.location.pathname.toLowerCase().includes('/game/fleets')) return;
    document.querySelectorAll('td').forEach(td => {
        // Cache the parsed target on the cell so repeat passes only recompute the text.
        let ms = td.getAttribute('data-aw-eta-ms');
        if (ms == null) {
            const d = readFleetArrival(td);
            if (!d) return;
            // A fleet's nominal ETA (the game's own displayed arrival time) is not when it
            // actually lands — fleets are only processed on the Fleet hosting cycle's own
            // tick (every 2 minutes, e.g. :00, :02, :04...), so the real landing time is
            // the first such tick AT OR AFTER the nominal ETA. Rounded once here, off the
            // ORIGINAL nominal ETA (not re-rounded on every render pass) — the tick grid
            // itself doesn't move, only "now" does, so caching is safe. If the footer's
            // Fleet hosting cycle badge isn't rendered yet, skip caching for now (don't
            // lock in an unrounded value) and retry on the next view-hook pass instead.
            const cycleTimer = findFleetCycleTimer();
            if (!cycleTimer) return;
            // data-seconds, not data-value — see findServerCycleTimer's call site for why.
            const cycleSeconds = parseInt(cycleTimer.getAttribute('data-seconds'), 10) || 0;
            const cycleRepeat = parseInt(cycleTimer.getAttribute('data-repeat'), 10) || 0;
            const landMs = cycleRepeat > 0 ? nextCycleTickAtOrAfter(d.getTime(), cycleSeconds, cycleRepeat) : d.getTime();
            ms = String(landMs);
            td.setAttribute('data-aw-eta-ms', ms);
        }
        let span = td.querySelector('.aw-fleet-eta');
        if (!span) {
            span = document.createElement('span');
            span.className = 'aw-fleet-eta';
            span.style.whiteSpace = 'nowrap';
            span.innerHTML = ' <span style="color:#fff">|</span> <span class="aw-fleet-eta-t" style="color:#ced4da"></span>';
            td.appendChild(span);
        }
        span.querySelector('.aw-fleet-eta-t').textContent = fmtFleetRemaining(Number(ms) - Date.now());
    });
}

// ---------------------------------------------------------------
// "SELECT A FLEET" LAUNCH MODAL — /Game/Map/SolarSystem/{id}
// Clicking a target's crosshair icon opens a modal listing each eligible fleet with an
// absolute-time ETA column ("18:32:17 - Sept 04", same format as the Fleets page). Unlike
// initFleetTimers this is a pre-launch projection, not a fleet already in transit, so there's
// no Fleet hosting cycle tick to round up to — just the raw ETA-minus-now travel time. Reuses
// parseFleetArrival/fmtFleetRemaining above since the ETA text format is identical.
// ---------------------------------------------------------------
export function initFleetLaunchModalETA() {
    document.querySelectorAll('table').forEach(table => {
        const headRow = table.querySelector('thead tr');
        if (!headRow) return;
        const headCells = [...headRow.querySelectorAll('th')];
        const etaIndex = headCells.findIndex(th => th.textContent.trim() === 'ETA');
        if (etaIndex === -1) return;

        table.querySelectorAll('tbody tr').forEach(row => {
            const td = row.querySelectorAll('td')[etaIndex];
            if (!td) return;

            let ms = td.getAttribute('data-aw-launch-eta-ms');
            if (ms == null) {
                const d = readFleetArrival(td);
                if (!d) return;
                ms = String(d.getTime());
                td.setAttribute('data-aw-launch-eta-ms', ms);
            }
            let span = td.querySelector('.aw-fleet-eta');
            if (!span) {
                span = document.createElement('span');
                span.className = 'aw-fleet-eta';
                span.style.whiteSpace = 'nowrap';
                span.innerHTML = ' <span style="opacity:.6">|</span> <span class="aw-fleet-eta-t" style="color:#ced4da"></span>';
                td.appendChild(span);
            }
            span.querySelector('.aw-fleet-eta-t').textContent = fmtFleetRemaining(Number(ms) - Date.now());
        });
    });
}

// ---------------------------------------------------------------
// FLEET LAUNCH TARGET DOSSIER — /Game/Fleets/Launch/{id}
// Once BOTH System and Planet # are picked, shows what the hub knows about that one
// destination: owner/pop/Starbase/siege/Best-Guarded, who has a fleet there right now
// (ours flagged separately), and any recent battle nearby — right on the launch form, so
// nobody has to alt-tab to the dashboard before committing a fleet.
//
// Triggers a live DOM scan of the destination system first (scrapeSystemById — DOM-only,
// no API budget cost, same call the dashboard's "Update" button already uses), so this
// syncs fresh intel for the WHOLE alliance, not just whoever opened the form. Out of
// vision, the scan is a safe no-op and the dossier falls back to whatever's already on
// file (see fleet-launch-target-dossier.js's own freshness note for how that reads).
//
// No manual change listeners: like every other init function here, this runs on each
// settled view-hook pass (spy.js) and is itself cheap to skip — re-render only happens
// when the (systemId, planetIndex) pair actually changed since the last pass, tracked via
// a data attribute on the injected row itself rather than module state, so a page
// navigation away and back starts clean.
// ---------------------------------------------------------------
let dossierFetchInFlight = false;

export async function initFleetLaunchTargetDossier() {
    if (!window.location.pathname.toLowerCase().includes('/game/fleets/launch/')) return;
    const systemSel = document.getElementById('System');
    const planetSel = document.getElementById('PlanetIndex');
    if (!systemSel || !planetSel) return;

    const systemId = parseInt(systemSel.value, 10);
    const planetIndex = parseInt(planetSel.value, 10);
    if (!Number.isInteger(systemId) || systemId <= 0
        || !Number.isInteger(planetIndex) || planetIndex < 1 || planetIndex > 12) {
        return; // nothing usable picked yet
    }
    const key = `${systemId}:${planetIndex}`;

    let container = document.getElementById('aw-target-dossier');
    if (container && container.getAttribute('data-key') === key) return; // already showing this exact target
    if (dossierFetchInFlight) return; // next settled view-hook pass retries; avoids overlapping fetches

    if (!container) {
        const planetRow = planetSel.closest('tr');
        if (!planetRow) return;
        container = document.createElement('tr');
        container.id = 'aw-target-dossier';
        const cell = document.createElement('td');
        cell.colSpan = 4;
        cell.style.cssText = 'padding-top:6px;';
        container.appendChild(cell);
        planetRow.insertAdjacentElement('afterend', container);
    }
    container.setAttribute('data-key', key);
    container.querySelector('td').innerHTML = '<div style="color:#888">🎯 Scanning target…</div>';

    dossierFetchInFlight = true;
    try {
        await scrapeSystemById(systemId); // best-effort; a stale/no-vision scan just leaves the fallback in place
        const res = await fetch(`/hub-api/intel/target-dossier?systemId=${systemId}&planetIndex=${planetIndex}`);
        const data = await res.json();
        // The target may have changed again while this was in flight — a stale response
        // must not overwrite whatever the user is looking at now.
        if (container.getAttribute('data-key') !== key) return;
        const cell = container.querySelector('td');
        if (!data || !data.success) { cell.innerHTML = '<div style="color:#e88">Could not load target intel.</div>'; return; }
        cell.innerHTML = buildTargetDossierHtml(data);
    } catch (err) {
        console.warn('[Spy] fleet-launch target dossier failed:', err.message);
        if (container.getAttribute('data-key') === key) {
            container.querySelector('td').innerHTML = '<div style="color:#e88">Could not load target intel.</div>';
        }
    } finally {
        dossierFetchInFlight = false;
    }
}

// ---------------------------------------------------------------
// SYSTEM PLAN (2026-09-16) — /Game/Map/SolarSystem/{id}
// A compact, collapsed panel showing the ONE standing note an admin has written for this
// system (see database.js's system_plans comment — deliberately not a log, "there
// shouldn't be a messaging board, there should be 1-2 messages from admins"). Written and
// edited entirely through the !splan Discord command; this only reads and displays.
//
// Placed after the native hosting-cycle timer row (Current time / Fleet hosting / Standard
// hosting / Trade hosting badges) rather than a hand-picked spot inside the system table,
// because that row is a shared partial present near the bottom of most game pages, so
// anchoring to it (via the [data-clock] element it always contains) works without depending
// on the exact layout of the system-page table above it.
// ---------------------------------------------------------------
// BUG (2026-09-16b, found live: toggle on, plan written, bot working, nothing rendered):
// the Current-time/hosting-cycle badges sit in a BARE `.col text-start small ms-1` div
// directly under `.container` — it is NOT wrapped in its own `.row` the way every other
// section of the page is. `.closest('.row')` only walks ANCESTORS, and the nearest `.row`
// on this page is a preceding SIBLING of that `.col`, not a container of it — so the lookup
// always returned null, the function silently no-opped past its own `if (!anchor...)` guard,
// and nothing was ever inserted. Confirmed against the real page markup pasted for this
// feature's design, not guessed. Anchoring to the `.col` itself instead: a literal
// `class="col ..."` is unambiguous here since nothing nearby carries the bare "col" token
// (siblings are `badge ...` spans, not columns).
function systemPlanTimersRow() {
    const clock = document.querySelector('[data-clock]');
    return clock ? clock.closest('.col') : null;
}

// Cached for the page's lifetime — this never changes mid-session, and every system-page
// navigation would otherwise cost a fresh /hub-api/me round trip just to decide whether to
// draw two buttons.
let _isSystemPlanAdminCache = null;
async function isSystemPlanAdmin() {
    if (_isSystemPlanAdminCache !== null) return _isSystemPlanAdminCache;
    try {
        const res = await fetch('/hub-api/me');
        const data = await res.json();
        _isSystemPlanAdminCache = !!(data && data.role === 'admin');
    } catch (err) {
        _isSystemPlanAdminCache = false;
    }
    return _isSystemPlanAdminCache;
}

// Save/delete round-trip shared by both the "Edit" and "Add" flows below — same endpoint
// !splan's web counterpart (routes/intel.js) exposes, same admin/enabled checks server-side
// regardless of what this client believes.
async function saveSystemPlan(systemId, note) {
    const res = await fetch(`/hub-api/intel/system-plan/${systemId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note }),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok && body.success, error: body.error, plan: body.plan };
}
async function deleteSystemPlan(systemId) {
    const res = await fetch(`/hub-api/intel/system-plan/${systemId}`, { method: 'DELETE' });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok && body.success, error: body.error };
}

// HTML comes from system-plan-panel.js, which is pure and Node-tested
// (src/utils/system-plan-panel.test.js) — this only wires up the DOM: the click-to-expand
// toggle, the admin Edit/Delete/Add buttons, and where the panel gets inserted.
function renderSystemPlanPanel(systemId, plan, isAdmin) {
    const { buildSystemPlanHtml, buildSystemPlanEditFormHtml } = globalThis.AWSystemPlanPanel;
    const wrap = document.createElement('div');
    wrap.className = 'row';
    wrap.id = 'aw-system-plan';
    wrap.innerHTML = buildSystemPlanHtml(plan, { formatUpdatedAt: (v) => formatSqliteUtc(v, undefined, ''), isAdmin });

    const header = wrap.querySelector('[data-aw-splan-toggle]');
    const body = wrap.querySelector('[data-aw-splan-body]');
    const chevron = wrap.querySelector('[data-aw-splan-chevron]');
    header.addEventListener('click', () => {
        const open = body.style.display !== 'none';
        body.style.display = open ? 'none' : 'block';
        chevron.className = open ? 'bi bi-chevron-down' : 'bi bi-chevron-up';
    });

    if (!isAdmin) return wrap;

    // Replaces the WHOLE panel (not just the card inside it) with the edit form, matching
    // what the Discord Edit modal shows — a single pre-filled box, not a collapse/header
    // still sitting above it. buildSystemPlanEditFormHtml already returns its own
    // .col-md-12 wrapper, so this must replace at the same level that wrapper belongs at
    // (wrap's own children), not nest it a level deeper inside the existing card.
    wrap.querySelector('[data-aw-splan-edit-btn]').addEventListener('click', (e) => {
        e.stopPropagation();
        wrap.innerHTML = buildSystemPlanEditFormHtml(plan.note);
        wireEditForm(wrap, systemId);
    });
    wrap.querySelector('[data-aw-splan-delete-btn]').addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!window.confirm('Delete this system plan? This cannot be undone.')) return;
        const result = await deleteSystemPlan(systemId);
        if (!result.ok) { window.alert(result.error || 'Failed to delete the plan.'); return; }
        wrap.remove();
    });
    return wrap;
}

// Shared by both the Edit button's swap-in form and the Add-a-plan flow — reads the
// textarea, saves, and re-renders the WHOLE panel from the server's response so the byline
// (author/editor/timestamp) is never something this client has to compute itself.
function wireEditForm(card, systemId) {
    const { readSystemPlanEditForm } = globalThis.AWSystemPlanPanel;
    const status = card.querySelector('[data-aw-splan-status]');
    card.querySelector('[data-aw-splan-cancel-btn]').addEventListener('click', () => {
        // Re-running the fetch is simpler and more honest than trying to restore the exact
        // prior DOM by hand, and it costs one cheap request.
        _awSystemPlanForceRefetch = true;
        initSystemPlan();
    });
    card.querySelector('[data-aw-splan-save-btn]').addEventListener('click', async (e) => {
        const note = readSystemPlanEditForm(card);
        if (!note) { status.textContent = 'Plan text cannot be empty.'; return; }
        e.currentTarget.disabled = true;
        status.textContent = 'Saving…';
        const result = await saveSystemPlan(systemId, note);
        if (!result.ok) {
            status.textContent = result.error || 'Failed to save.';
            e.currentTarget.disabled = false;
            return;
        }
        _awSystemPlanForceRefetch = true;
        initSystemPlan();
    });
}

// initSystemPlan()'s own data-key skip (below) exists so a routine view-hook re-pass
// doesn't re-fetch a page the admin isn't touching — but right after a save/delete THIS
// client just caused, that same skip would show the stale pre-edit panel. One-shot flag
// rather than threading a "force" parameter through every view-hook call site.
let _awSystemPlanForceRefetch = false;

export async function initSystemPlan() {
    const match = window.location.pathname.match(/solarsystem\/(\d+)/i) || window.location.pathname.match(/\/system\/(\d+)/i);
    const systemId = match ? parseInt(match[1], 10) : NaN;
    if (!Number.isInteger(systemId) || systemId <= 0) return;

    const existing = document.getElementById('aw-system-plan');
    const existingPrompt = document.getElementById('aw-system-plan-add');
    const force = _awSystemPlanForceRefetch;
    _awSystemPlanForceRefetch = false;
    // Same data-key skip as the target dossier: a navigation to a DIFFERENT system id (or a
    // just-completed save/delete) is what re-fetches, not every view-hook pass on the page.
    if (!force && ((existing && existing.getAttribute('data-key') === String(systemId))
        || (existingPrompt && existingPrompt.getAttribute('data-key') === String(systemId)))) return;

    let data;
    try {
        const res = await fetch(`/hub-api/intel/system-plan/${systemId}`);
        data = await res.json();
    } catch (err) {
        return; // best-effort — next view-hook pass retries
    }
    if (!data || !data.success) return;

    if (existing) existing.remove();
    if (existingPrompt) existingPrompt.remove();
    if (!data.enabled) return; // toggle off: show nothing, admin controls included

    const anchor = systemPlanTimersRow();
    if (!anchor || !anchor.parentNode) return;

    if (data.plan) {
        const isAdmin = await isSystemPlanAdmin();
        const panel = renderSystemPlanPanel(systemId, data.plan, isAdmin);
        panel.setAttribute('data-key', String(systemId));
        anchor.insertAdjacentElement('afterend', panel);
        return;
    }

    // Nothing written yet. Only admins get an affordance to change that — anyone else
    // seeing "no plan yet" for every system they ever visit would just be noise.
    const isAdmin = await isSystemPlanAdmin();
    if (!isAdmin) return;

    const { buildAddPlanPromptHtml, buildSystemPlanEditFormHtml } = globalThis.AWSystemPlanPanel;
    const promptWrap = document.createElement('div');
    promptWrap.className = 'row';
    promptWrap.id = 'aw-system-plan-add';
    promptWrap.setAttribute('data-key', String(systemId));
    promptWrap.innerHTML = buildAddPlanPromptHtml();
    anchor.insertAdjacentElement('afterend', promptWrap);

    promptWrap.querySelector('[data-aw-splan-add-btn]').addEventListener('click', () => {
        promptWrap.innerHTML = buildSystemPlanEditFormHtml('');
        wireEditForm(promptWrap, systemId);
    });
}

// ---------------------------------------------------------------
// SYSTEM VISION — /Game/Map/SolarSystem/{id}
// Who sees this system, as three collapsed tables: confirmed (red), possible (yellow) and
// friendly (green). The server decides who belongs where (src/utils/system-vision.js) and
// system-vision-panel.js builds the HTML; this only fetches, inserts and wires the toggles.
// It reads what the hub already holds — no request to the game.
//
// ORDER ON THE PAGE: below the system-plan block, whichever of the two finishes first. The
// plan panel (or the admins' "Add a system plan" button) always inserts itself directly
// after the timers row, so it lands above anything already there; this one goes after the
// plan block when that exists and after the timers row when it does not. Both arrival
// orders, and a plan re-render after a save, therefore give the same layout — and the
// panel still shows for a member who has no plan block at all.
// ---------------------------------------------------------------
export async function initSystemVision() {
    const match = window.location.pathname.match(/solarsystem\/(\d+)/i) || window.location.pathname.match(/\/system\/(\d+)/i);
    const systemId = match ? parseInt(match[1], 10) : NaN;
    if (!Number.isInteger(systemId) || systemId <= 0) return;

    // Same data-key skip as the system plan: a navigation to a different system re-fetches,
    // a routine view-hook pass over the same page does not.
    const existing = document.getElementById('aw-system-vision');
    if (existing && existing.getAttribute('data-key') === String(systemId)) return;

    // Checked BEFORE the fetch. With nowhere to put the panel nothing is ever inserted, so
    // no data-key is left behind to stop the next pass — and every view-hook pass on such a
    // page would run the whole-roster query again just to throw the answer away.
    if (!systemPlanTimersRow()) return;

    let data;
    try {
        const res = await fetch(`/hub-api/intel/system-vision/${systemId}`);
        data = await res.json();
    } catch (err) {
        return; // best-effort — the next view-hook pass retries
    }

    // The await above is where a second pass, or a navigation, can overtake this one.
    const current = window.location.pathname.match(/solarsystem\/(\d+)/i) || window.location.pathname.match(/\/system\/(\d+)/i);
    if (!current || parseInt(current[1], 10) !== systemId) return;
    const stale = document.getElementById('aw-system-vision');
    if (stale && stale.getAttribute('data-key') === String(systemId)) return;
    if (stale) stale.remove();

    // known: false is a system the hub has no coordinates for. No panel is better than
    // three tables that say "nobody" about a system nothing can be measured to.
    if (!data || !data.success || !data.known) return;

    const anchor = document.getElementById('aw-system-plan')
        || document.getElementById('aw-system-plan-add')
        || systemPlanTimersRow();
    if (!anchor || !anchor.parentNode) return;

    const wrap = document.createElement('div');
    wrap.className = 'row';
    wrap.id = 'aw-system-vision';
    wrap.setAttribute('data-key', String(systemId));
    wrap.innerHTML = globalThis.AWSystemVisionPanel.buildSystemVisionHtml(data, {
        formatIntelAge: (v) => formatSqliteUtc(v, undefined, ''),
    });

    wrap.querySelectorAll('[data-aw-svision-kind]').forEach(section => {
        const body = section.querySelector('[data-aw-svision-body]');
        const chevron = section.querySelector('[data-aw-svision-chevron]');
        section.querySelector('[data-aw-svision-toggle]').addEventListener('click', () => {
            const open = body.style.display !== 'none';
            body.style.display = open ? 'none' : 'block';
            chevron.className = open ? 'bi bi-chevron-down' : 'bi bi-chevron-up';
        });
    });

    anchor.insertAdjacentElement('afterend', wrap);
}

// ---------------------------------------------------------------
// ALLIANCE RELATION ICONS (issue #114) — every AW page, unconditional
// Wherever the game itself renders an alliance tag it does so as a link to
// /Game/Alliance/Profile/{id} with the tag as the link text (confirmed live: system rows,
// player profiles, the alliance page all use this exact same pattern) — so one generic pass
// over that one selector covers every page that shows a [TAG], with no per-page-type logic
// needed. Admin-configured allied/war tag lists (GET /hub-api/intel/alliance-relations);
// any tag in neither list is neutral and gets no icon.
// ---------------------------------------------------------------
let _allianceRelationsCache = null; // fetched once per page load — settings rarely change mid-session
async function getAllianceRelations() {
    if (_allianceRelationsCache) return _allianceRelationsCache;
    try {
        const res = await fetch('/hub-api/intel/alliance-relations');
        const data = await res.json();
        if (data && data.success) {
            _allianceRelationsCache = { allied: new Set(data.allied), war: new Set(data.war) };
        }
    } catch (e) {
        // Leave cache null — next view-hook pass retries.
        console.warn('[Spy] alliance-relations fetch failed:', e.message);
    }
    return _allianceRelationsCache;
}

export async function initAllianceRelationIcons() {
    const relations = await getAllianceRelations();
    if (!relations || (relations.allied.size === 0 && relations.war.size === 0)) return;

    document.querySelectorAll('a[href^="/Game/Alliance/Profile/"]').forEach(link => {
        // Idempotency: aw- prefix matches spy.js's MutationObserver "OURS" filter, so
        // injecting this never triggers another view-hook pass on itself.
        if (link.nextElementSibling && link.nextElementSibling.classList.contains('aw-relation-icon')) return;

        const tag = (link.textContent || '').trim().toUpperCase();
        let icon = null, label = null;
        if (relations.allied.has(tag)) { icon = '🤝'; label = 'Allied'; }
        else if (relations.war.has(tag)) { icon = '⚔️'; label = 'At war'; }
        if (!icon) return;

        const span = document.createElement('span');
        span.className = 'aw-relation-icon';
        span.style.marginLeft = '2px';
        span.title = label;
        span.textContent = icon;
        link.parentNode.insertBefore(span, link.nextSibling);
    });
}

// ---------------------------------------------------------------
// ECO BONUS RANKING — JOINED-DATE COLUMN
// /Ranking/EcoBonus lists players in fixed groups (the ranking bucket the game re-shuffles
// players between); a member asked to see each player's join date so they can gauge how many
// older players sit in their own and neighboring groups and predict when they'll get moved.
// The table has a fixed "#/Rank +/-/Name/Eco Bonus" header, group-divider rows (a single
// colspan=4 td, class "lowlight", text starting with "Group "), and 4-cell player rows whose
// name cell holds a[href^="/Game/Players/Profile/{id}"] — confirmed live.
// ---------------------------------------------------------------
let _joinedDatesCache = null; // id -> raw ISO 'joined' string; fetched once per page load
async function getJoinedDates() {
    if (_joinedDatesCache) return _joinedDatesCache;
    try {
        const res = await fetch('/hub-api/intel/joined-dates');
        const data = await res.json();
        if (data && data.success) {
            _joinedDatesCache = new Map(data.players.map(p => [p.id, p.joined]));
        }
    } catch (e) {
        // Leave cache null — next view-hook pass retries.
        console.warn('[Spy] joined-dates fetch failed:', e.message);
    }
    return _joinedDatesCache;
}

function formatJoinedAge(joinedIso) {
    const d = parseTimestamp(joinedIso);
    if (!d) return null;
    const secs = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    const days = Math.floor(secs / 86400);
    const hours = Math.floor((secs % 86400) / 3600);
    const age = days > 0 ? `${days}d ${hours}h` : `${hours}h`;
    const dateLabel = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    return { age, dateLabel };
}

export async function initEcoBonusJoinDates() {
    // The ranking page renders several <table>s (layout/nav included), so match on the
    // one whose header is actually "#/Rank +//Name/Eco Bonus" rather than assuming order.
    const table = [...document.querySelectorAll('table')].find(t => {
        const head = t.querySelector('thead tr');
        return head && /eco bonus/i.test(head.textContent);
    });
    if (!table) return;
    const headRow = table.querySelector('thead tr');
    if (headRow.querySelector('.aw-joined-header')) return; // already run

    const joined = await getJoinedDates();
    if (!joined) return;

    const th = document.createElement('th');
    th.className = 'aw-joined-header';
    th.textContent = 'Joined';
    headRow.appendChild(th);

    table.querySelectorAll('tbody tr').forEach(row => {
        const cells = row.querySelectorAll('td');
        if (cells.length !== 4) return; // skip group-divider rows (colspan=4, 1 cell)
        if (row.querySelector('.aw-joined-cell')) return; // already run

        const link = cells[2].querySelector('a[href^="/Game/Players/Profile/"]');
        const playerId = link ? parseInt(link.getAttribute('href').split('/').pop(), 10) : null;
        const joinedIso = playerId !== null ? joined.get(playerId) : null;

        const td = document.createElement('td');
        td.className = 'aw-joined-cell';
        const info = joinedIso ? formatJoinedAge(joinedIso) : null;
        if (info) {
            td.title = formatLocalDateTime(joinedIso);
            td.textContent = `${info.dateLabel} (${info.age})`;
        } else {
            td.textContent = '—';
        }
        row.appendChild(td);
    });
}

(function autoScrapeRankings() {
    if (!window.location.pathname.toLowerCase().includes('/ranking/bestguarded')) return;

    console.log('[Hub Tracker] Best Guarded ranking channel recognized. Evaluating metrics...');
    const lastUpdateSpan = document.querySelector('span[data-utc]');
    const tickTimestamp = lastUpdateSpan ? lastUpdateSpan.getAttribute('data-utc') : null;

    if (!tickTimestamp) {
        console.warn('[Hub Tracker] Missing core timestamp metric data element attributes.');
        return;
    }

    const rows = document.querySelectorAll('table.table tbody tr');
    const processedEntries = [];

    rows.forEach(row => {
        const targetLink = row.querySelector('a[href^="/Game/Map/Planet/"]');
        if (!targetLink) return;

        const planetId = parseInt(targetLink.getAttribute('href').split('/').pop(), 10);
        const tds = row.querySelectorAll('td');

        if (tds.length >= 5 && !isNaN(planetId)) {
            // Normalize spaces and convert raw space breaks cleanly
            const parsedCvValue = tds[4].innerText.replace(/\u00a0/g, ' ').trim();
            processedEntries.push({ planet_id: planetId, cv: parsedCvValue });
        }
    });

    if (processedEntries.length > 0) {
        fetch('/hub-api/sync/best-guarded', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ last_update: tickTimestamp, entries: processedEntries })
        })
        .then(res => res.json())
        .then(data => {
            if (data.skipped) {
                console.log('[Hub Tracker] Sync execution skipped: Data already updated for this current day block.');
            } else {
                console.log('[Hub Tracker] Daily guarded tracking updates successfully recorded.');
            }
        })
        .catch(err => console.error('[Hub Tracker] Ranking update injection error trace:', err));
    }
})();

// War-tool groundwork (2026-09-20): /Ranking/StrongestFleet top-50, keyed by `rank` —
// a player can hold more than one fleet in the ranking at once, so rank is the only value
// unique per row. Since 2026-10-04 the page also prints each fleet's planet. Columns are
// found by their header text, not position: that new Planet column shifted every field
// one place to the right under the old fixed indices, and the server stored CV as
// destroyers for four days. The server also rejects any row whose CV does not add up
// from its ships, so a future shift fails loudly instead.
function strongestFleetColumns(table) {
    const cols = {};
    table.querySelectorAll('thead th').forEach((th, i) => {
        const t = th.textContent.toLowerCase();
        if (t.includes('planet')) cols.planet = i;
        else if (t.includes('combat value') || /\bcv\b/.test(t)) cols.cv = i;
        else if (t.includes('destroyer')) cols.destroyers = i;
        else if (t.includes('cruiser')) cols.cruisers = i;
        else if (t.includes('battleship')) cols.battleships = i;
    });
    return ['cv', 'destroyers', 'cruisers', 'battleships'].every(k => cols[k] != null) ? cols : null;
}

(function autoScrapeStrongestFleet() {
    if (!window.location.pathname.toLowerCase().includes('/ranking/strongestfleet')) return;

    console.log('[Hub Tracker] Strongest Fleet ranking channel recognized. Evaluating metrics...');

    const table = document.querySelector('table.table');
    const cols = table && strongestFleetColumns(table);
    if (!cols) {
        console.warn('[Hub Tracker] Strongest Fleet: column headers not recognised, not syncing.');
        return;
    }

    const processedEntries = [];
    table.querySelectorAll('tbody tr').forEach(row => {
        const tds = row.querySelectorAll('td');
        if (tds.length < 6) return;

        const rank = parseInt(tds[0].innerText.trim(), 10);
        const ownerLink = row.querySelector('a[href^="/Game/Players/Profile/"]');
        const playerId = ownerLink ? parseInt(ownerLink.getAttribute('href').split('/').pop(), 10) : null;
        const num = (key) => Math.round(parseLocaleNumber(tds[cols[key]].innerText));

        if (isNaN(rank)) return;
        processedEntries.push({
            rank,
            player_id: isNaN(playerId) ? null : playerId,
            planet: cols.planet != null ? tds[cols.planet].innerText.trim() : null,
            cv: num('cv'),
            destroyers: num('destroyers'),
            cruisers: num('cruisers'),
            battleships: num('battleships'),
        });
    });

    if (processedEntries.length > 0) {
        fetch('/hub-api/sync/strongest-fleet', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rows: processedEntries })
        })
        .then(res => res.json())
        .then(() => console.log('[Hub Tracker] Strongest Fleet ranking synced.'))
        .catch(err => console.error('[Hub Tracker] Strongest Fleet ranking sync error trace:', err));
    }
})();
