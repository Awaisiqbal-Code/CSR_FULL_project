'use strict';
// Clock-skew guard in the cutoff filter (v784). Message timestamps come from
// WhatsApp's own date labels and are real-time correct, but the future ceiling
// (endMs) is derived from the LOCAL PC clock. When that clock lags real time,
// the old bound (Date.now() + 2 min) fell BEFORE a chat's genuine recent
// messages and discarded them as "future" -> the chat then reported
// "No extractable messages". The guard anchors the ceiling to the newest
// message actually present, so real recent messages are never dropped.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('node:assert/strict');
const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'content.js'), 'utf8');
const start = src.indexOf('  filterByCutoff = function (list, startDate) {');
const end = src.indexOf('\n  var __LOV_TRUNCATED__', start + 1);
assert(start > 0 && end > start, 'v784 region found');

const DAY = 86400000;
const now = Date.UTC(2026, 10, 25, 12, 0, 0);   // what the chat's real "today" is
// Simulate a PC clock that lags real time by 3 days: the future ceiling the
// collector computed is well before the chat's recent messages.
const staleCeiling = now - 3 * DAY + 120000;

const ctx = {
  __LOV_LAST_STATS__: null,
  __lovEndFor: () => staleCeiling,     // clock-behind ceiling
  detectDateOrder: () => 'DMY',
  __lovStampMs: () => null,            // messages carry tsMs directly
  isFinite: isFinite,
};
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + '\nthis.filter = filterByCutoff;', ctx);

const startDate = new Date(now - 7 * DAY);       // server cutoff: a week back (real time)
const older = { tsMs: now - 10 * DAY, text: 'before the window' };   // genuinely out of window
const oldish = { tsMs: now - 5 * DAY, text: 'in window, before stale ceiling' };
const recent = { tsMs: now - 1 * DAY, text: 'recent, AFTER the stale clock ceiling' };
const newest = { tsMs: now, text: 'newest message' };

const kept = ctx.filter([older, oldish, recent, newest], startDate);
const texts = kept.map(m => m.text);

assert(!texts.includes('before the window'), 'genuinely out-of-window message still dropped');
assert(texts.includes('in window, before stale ceiling'), 'in-window message kept');
assert(texts.includes('recent, AFTER the stale clock ceiling'),
  'recent message is NOT dropped as "future" despite the lagging PC clock');
assert(texts.includes('newest message'), 'newest message kept');
assert.equal(kept.length, 3, 'exactly the three in-window-or-newer messages survive');

// Marker: the guard is actually present in source, not just emulated here.
assert(/Clock-skew guard\./.test(src), 'clock-skew guard present in content.js');
assert(/__csrMaxTs \+ 86400000 > endMs/.test(src), 'ceiling anchored to newest message + a day');

console.log('PASS clock-skew ceiling: recent messages survive a lagging PC clock, old window still enforced');
