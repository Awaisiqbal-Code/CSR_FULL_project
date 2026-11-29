'use strict';
// Group-tail direction propagation. WhatsApp draws a direction tail only on the
// FIRST message of each run and starts a new run (new tail) whenever the sender
// changes, so every tail-less message between two tails shares the leading tail's
// direction. Voices often lack a WhatsApp true_/false_ id and a tail, so their own
// guess (aria/geometry) can be wrong; __csrGroupCorrect carries the last reliable
// direction onto those voices. Text and reliably-classified messages are untouched.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('node:assert/strict');
const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'content.js'), 'utf8');
const start = src.indexOf('  function __csrReliableDir(');
const end = src.indexOf('\n  scanRenderedRows = function', start);
assert(start > 0 && end > start, 'reliable/group helpers region found');

const ctx = {};
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + '\nthis.reliable = __csrReliableDir;\nthis.step = __csrGroupCorrect;', ctx);

// --- reliable classification: only id/tail/tick are trustworthy on their own ---
for (const p of ['whatsapp_id', 'tail_out', 'tail_in', 'status_tick']) {
  assert.equal(ctx.reliable(p), true, p + ' is reliable');
}
for (const p of ['aria_sender', 'message_out_wrapper', 'message_in_wrapper', 'inner_message_wrapper', 'right_aligned_bubble', 'unknown', '']) {
  assert.equal(ctx.reliable(p), false, p + ' is a weak guess');
}

// --- propagation over an ordered run (mirrors the v752 scan) ---
// Simulate: outgoing tail-out voice, then two tail-less voices that aria wrongly
// flagged incoming. They must inherit the group's outgoing direction.
let g = null;
const run = (proof, dirFromMe, media, fromMe) => {
  const r = ctx.step(g, proof, dirFromMe, media, fromMe);
  g = r.groupDir;
  return r.fromMe;
};

// 1) Leader voice carries tail-out -> outgoing, sets the group.
assert.equal(run('tail_out', true, 'voice', true), true, 'leader tail-out voice stays outgoing');
// 2) Next voices have no tail; aria wrongly says incoming (false) -> corrected to outgoing.
assert.equal(run('aria_sender', false, 'voice', false), true, 'tail-less voice inherits outgoing group');
assert.equal(run('unknown', null, 'voice', false), true, 'unknown-direction voice inherits outgoing group');

// 3) Sender switches: an incoming voice leads with tail-in -> flips the group.
assert.equal(run('tail_in', false, 'voice', false), false, 'tail-in voice leads an incoming group');
assert.equal(run('aria_sender', true, 'voice', true), false, 'tail-less voice after tail-in becomes incoming');

// 4) A TEXT message with a weak guess is NEVER corrected (text keeps its own value).
g = true; // group is outgoing
assert.equal(ctx.step(true, 'aria_sender', false, undefined, false).fromMe, false, 'weak text is not touched');
// 5) A reliably-classified text updates the group but is itself unchanged.
let r5 = ctx.step(null, 'whatsapp_id', false, undefined, false);
assert.equal(r5.fromMe, false, 'reliable text keeps its own direction');
assert.equal(r5.groupDir, false, 'reliable text sets the group direction');
// 6) Voice with NO group yet (leader scrolled off) keeps its own guess.
assert.equal(ctx.step(null, 'aria_sender', true, 'voice', true).fromMe, true, 'no group => voice keeps its guess');
assert.equal(ctx.step(null, 'unknown', null, 'voice', false).fromMe, false, 'no group => unknown voice unchanged');

console.log('PASS voice direction group-tail propagation: tail-less voices inherit the reliable group direction');
