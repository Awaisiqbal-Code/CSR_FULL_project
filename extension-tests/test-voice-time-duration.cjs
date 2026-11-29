'use strict';
// Regression: a voice bubble has no data-pre-plain-text, and its innerText holds
// BOTH the playback duration (e.g. 0:01) and the real send clock (e.g. 12:30 AM).
// __csrMsgMins must read the CLOCK, never the duration. If it read the duration,
// two 0:01 voices would land on the same minute and one would be lost to dedup.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('node:assert/strict');
const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'content.js'), 'utf8');
const start = src.indexOf('  function parseClockMinutes(');
const end = src.indexOf('  function parseMmSsToMinutes(', start + 1);
assert(start > 0 && end > start, 'v459..v465 region found');

const ctx = {};
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + '\nthis.mins = __csrMsgMins;\nthis.clock = __csrClockMins;', ctx);

const rowOf = (txt) => ({ innerText: txt });

// 1) Incoming voice: duration 0:01 followed by clock 12:30 AM -> 0*60+... must be 12:30 AM.
const inMin = ctx.mins('voice', '', rowOf('0:01 12:30 AM'), '0:01');
assert.equal(inMin, 0 * 60 + 30, 'incoming voice reads 12:30 AM clock, not the 0:01 duration');

// 2) Outgoing voice at 12:31 AM, SAME 0:01 duration -> must differ from the incoming one.
const outMin = ctx.mins('voice', '', rowOf('0:01 12:31 AM'), '0:01');
assert.equal(outMin, 0 * 60 + 31, 'outgoing voice reads 12:31 AM clock');
assert.notEqual(inMin, outMin, 'two same-duration voices resolve to DISTINCT times (no collision)');

// 3) A 2:30 duration must never corrupt a 12:30 clock substring.
const tricky = ctx.mins('voice', '', rowOf('2:30 12:30 PM'), '2:30');
assert.equal(tricky, 12 * 60 + 30, 'duration 2:30 stripped as a whole token, clock 12:30 PM kept');

// 4) 24h-locale voice (no AM/PM): clock 00:31, duration 0:01 -> strip duration, keep clock.
const h24 = ctx.mins('voice', '', rowOf('0:01 00:31'), '0:01');
assert.equal(h24, 0 * 60 + 31, '24h voice resolves its clock after the duration token is removed');

// 5) Clock-only duration edge: PM afternoon.
assert.equal(ctx.mins('voice', '', rowOf('0:08 3:16 PM'), '0:08'), 15 * 60 + 16, 'afternoon clock parsed');

// 6) NON-media path is unchanged: a plain text row still uses v459 on stamp.
assert.equal(ctx.mins('', '[9:21 PM, 11/30/2026] You:', rowOf('whatever'), undefined), 21 * 60 + 21, 'text message uses stamp clock (unchanged)');

console.log('PASS voice time: clock preferred over duration; same-duration voices stay distinct');
