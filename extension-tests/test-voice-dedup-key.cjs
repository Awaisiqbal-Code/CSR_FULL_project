'use strict';
// Regression: a voice with no real WhatsApp DOM id falls back to the synthetic
// de-dup key "timestamp|sender|dir|message|voice|". Voices have an empty
// data-pre-plain-text timestamp AND empty text, so two same-direction voices
// produce the IDENTICAL synthetic key and one is dropped as a false duplicate.
// __csrVoiceDedupKey appends the bubble clock-minute + duration so distinct
// voices stay distinct, while the SAME voice (same minute+duration) keeps one key.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('node:assert/strict');
const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'content.js'), 'utf8');
const start = src.indexOf('  function __csrVoiceDedupKey(');
const end = src.indexOf('\n  function ', start + 1);
assert(start > 0 && end > start, '__csrVoiceDedupKey region found');

const ctx = {};
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + '\nthis.k = __csrVoiceDedupKey;', ctx);

const base = '|You|out|message|voice|';   // synthetic key shared by all empty outgoing voices

// 1) Two outgoing voices, same duration, DIFFERENT minute -> distinct keys.
const a = ctx.k(base, 'voice', 31, '0:01', 1);   // 12:31 AM
const b = ctx.k(base, 'voice', 62, '0:01', 1);   // 1:02 AM
assert.notEqual(a, b, 'same-duration voices at different minutes get distinct keys');

// 2) Two outgoing voices, same minute, DIFFERENT duration -> distinct keys.
const c = ctx.k(base, 'voice', 62, '0:01', 1);
const d = ctx.k(base, 'voice', 62, '0:04', 4);
assert.notEqual(c, d, 'same-minute voices of different duration get distinct keys');

// 3) The SAME voice seen on two scan passes (identical inputs) -> identical key,
//    so it is still correctly de-duplicated and never sent twice.
assert.equal(ctx.k(base, 'voice', 31, '0:01', 1), ctx.k(base, 'voice', 31, '0:01', 1), 'same voice keeps one stable key across passes');

// 4) A real WhatsApp id key (no "|") is NEVER modified.
const realId = '3AB5710F2B89695D7A3D';
assert.equal(ctx.k(realId, 'voice', 31, '0:01', 1), realId, 'real-id voice key is untouched');

// 5) Non-voice messages are never touched, even with a synthetic key.
assert.equal(ctx.k('|You|out|message||hi', 'text', 31, undefined, undefined), '|You|out|message||hi', 'text key unchanged');
assert.equal(ctx.k(base.replace('voice', 'image'), 'image', 31, undefined, undefined), base.replace('voice', 'image'), 'image key unchanged');

console.log('PASS voice dedup key: distinct voices separated, same voice stable, real-id/text untouched');
