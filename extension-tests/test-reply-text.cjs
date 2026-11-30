'use strict';
// A reply bubble contains TWO selectable texts: the quoted preview (no
// data-pre-plain-text, often longer) and the actual message (inside the
// .copyable-text that carries data-pre-plain-text). extractSelectableText must
// return the ACTUAL message, never the quote.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('node:assert/strict');
const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'content.js'), 'utf8');
const start = src.indexOf('  function extractSelectableText(');
const end = src.indexOf('\n  function ', start + 1);
assert(start > 0 && end > start, 'extractSelectableText region found');

const ctx = { __csrDbg: () => false, __csrDbgLog: () => {} };
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + '\nthis.getText = extractSelectableText;', ctx);

// Mock a row: primarySel = ".copyable-text[data-pre-plain-text] span.selectable-text"
function row(primary, all) {
  return {
    querySelectorAll(sel) {
      const pick = sel.includes('[data-pre-plain-text]') ? primary : all;
      return pick.map(txt => ({ innerText: txt, textContent: txt }));
    }
  };
}

const quote = 'Name Saifullah Khan Last Qualification Bs Agriculture Passing Year Dec 2022 Percentage 2.85';
const reply = 'Can you afford 35 lakhs bank statement for 6 months';

// 1) Reply: quote is longer, but the real message (primary) must win.
assert.equal(ctx.getText(row([reply], [quote, reply])), reply, 'reply returns the message, not the longer quote');

// 2) Plain message: single stamped text.
assert.equal(ctx.getText(row(['Hello world'], ['Hello world'])), 'Hello world', 'plain message unchanged');

// 3) No stamped text at all -> fall back to the broad match (old behavior).
assert.equal(ctx.getText(row([], ['only text'])), 'only text', 'fallback keeps old behavior when no primary');

// 4) Multi-span real message -> longest primary span (behavior preserved within primary).
assert.equal(ctx.getText(row(['short', 'the longer real line'], ['short', 'the longer real line'])), 'the longer real line', 'longest primary span kept');

// 5) Empty -> empty string.
assert.equal(ctx.getText(row([], [])), '', 'no text => empty');

console.log('PASS reply text: actual message preferred over quoted preview');
