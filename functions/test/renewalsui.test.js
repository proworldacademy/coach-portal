'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

/* R-022 and R-051 on the Admin page (Dec 18, 2026): the screens only show what the engine answers and send the approval. */
test('Admin, Renewals: a button on Front desk, Approve per line and Approve all, two taps before anything is sent', () => {
  assert.match(html, /data-rn-open>Renewals<\/button>/); assert.match(html, /async function renewalsModal\(/);
  assert.match(html, /\/api\/admin\/renewals\/approve/); assert.match(html, /id="rn-all"/); assert.match(html, /data-rn-ok=/);
  assert.match(html, /Tap again: the card is charged now/); assert.match(html, /Tap again to approve/);
  assert.match(html, /Past its date, NOT charged/);
  const fn = html.slice(html.indexOf('async function renewalsModal('), html.indexOf('document.addEventListener(\'click\',ev=>{const b=ev.target.closest&&ev.target.closest(\'[data-hp-open]\')'));
  assert.ok(!/all:\s*true/.test(fn), 'Approve all sends the lines shown, never "everything"');
  assert.match(fn, /DB\.ctx&&DB\.ctx\.owner/, 'the on and off switches are drawn for owners');
  assert.match(src, /route === 'POST \/admin\/renewals\/approve'/); assert.match(src, /Only an owner switches renewal approval on or off/);
});
test('Admin, Family happiness: a button on Front desk, read only, the low scores first', () => {
  assert.match(html, /data-hp-open>Family happiness<\/button>/); assert.match(html, /\/api\/admin\/happiness\?months=6/);
  const fn = html.slice(html.indexOf('async function happinessModal('), html.indexOf('async function exceptionsModal('));
  assert.ok(fn.indexOf('Needs a call') < fn.indexOf('By month') && fn.indexOf('By month') < fn.indexOf('By coach'));
  assert.ok(!/liveApi\([^)]*,\s*\{/.test(fn), 'it sends nothing');
  assert.match(src, /route === 'GET \/admin\/happiness'/);
});
