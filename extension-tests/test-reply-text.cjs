'use strict';
// A reply bubble holds TWO selectable texts: the quoted preview (inside a
// "quoted-mention" container) and the actual message (not quoted). Both carry
// data-pre-plain-text, so the ONLY reliable discriminator is the quoted
// container. extractSelectableText must drop quoted text and return the message.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('node:assert/strict');
const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'content.js'), 'utf8');
const start = src.indexOf('  function extractSelectableText(');
const end = src.indexOf('\n  function ', start + 1);
assert(start > 0 && end > start, 'extractSelectableText region found');

const ctx = { __csrDbg: () => false, __csrDbgLog: () => {} };
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + '\nthis.getText = extractSelectableText;', ctx);

function node(text, quoted) {
  return {
    innerText: text, textContent: text,
    closest(sel) { return (quoted && /quot/i.test(sel)) ? { className: 'quoted-mention' } : null; }
  };
}
function row(nodes) { return { querySelectorAll() { return nodes; } }; }
const getText = nodes => ctx.getText(row(nodes));

const longQuote = 'Name Saifullah Khan Last Qualification Bs Agriculture Passing Year Dec 2022';

// 1) Reply: quote is longer, but it's dropped and the real (shorter) message wins.
assert.equal(getText([node(longQuote, true), node('Can you afford 35 lakhs', false)]), 'Can you afford 35 lakhs', 'reply returns message, not the longer quote');

// 2) Short reply "??" with a longer quote "Waiting".
assert.equal(getText([node('Waiting', true), node('??', false)]), '??', 'short reply kept over longer quote');

// 3) Plain message (no quote) unchanged.
assert.equal(getText([node('Hello world', false)]), 'Hello world', 'plain message unchanged');

// 4) Multi-span normal message -> longest non-quoted span.
assert.equal(getText([node('short', false), node('the longer real line', false)]), 'the longer real line', 'longest non-quoted span kept');

// 5) Edge: only quoted text present -> fall back so nothing is lost.
assert.equal(getText([node('only quote', true)]), 'only quote', 'all-quoted falls back, never empty');

// 6) Empty -> empty.
assert.equal(getText([]), '', 'no text => empty');

console.log('PASS reply text: quoted preview dropped, actual message kept');
