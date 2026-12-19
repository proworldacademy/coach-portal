'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');

/* Words on the parent's court and private sheets (Fix log F-70, F-46, F-47, Dec 17, 2026). */
const page = fs.readFileSync(path.join(__dirname, '..', '..', 'family', 'index.html'), 'utf8');

test('F-70: the court heading says "open at", never "free at" (a court costs $20 an hour)', () => {
  /* Dec 19, 2026 (R-053): Book a private no longer has a court step at all; Reserve a court keeps its own */
  assert.equal((page.match(/<h3>Court · open at /g) || []).length, 1); assert.ok(!page.includes('data-bk-pickcourt>Change court'), 'no Change court in Book a private'); assert.ok(page.includes('The academy assigns the court.'));
  assert.ok(!/<h3>[^<]*free at/i.test(page));
});

test('F-46: a waiting list of times or courts says what is loading', () => {
  assert.equal((page.match(/Loading times…/g) || []).length, 2);
  assert.equal((page.match(/Loading courts…/g) || []).length, 1); assert.equal((page.match(/Checking the courts…/g) || []).length, 1);
});

test('F-47: the answer after canceling a court stays 8 seconds', () => {
  assert.equal((page.match(/COURTSAID=\{msg:courtMsg\(c\),t:Date\.now\(\)\};toast\(COURTSAID\.msg,false,8000\)/g) || []).length, 2);
  assert.ok(page.includes('${courtSaid()}'), 'and it stays written under Your courts for a minute');
  assert.ok(page.includes('function toast(msg,err,ms){'));
});

test('F-69: a court has a booking reference like a private, CT- and six characters, the same every time for one court', () => {
  const CC = require('../lib/coachcal'); const a = CC.refOf('rent_20261217_2_0800', 'CT');
  assert.match(a, /^CT-[2-9A-Z]{6}$/); assert.equal(a, CC.refOf('rent_20261217_2_0800', 'CT')); assert.notEqual(a, CC.refOf('rent_20261218_2_0800', 'CT'));
  assert.match(CC.refOf('x'), /^PV-/);
  assert.ok(page.includes("' · Booking ref '+esc(v.ref)"));
});

/* Fix log F-54, F-66, F-86, F-60, F-61 (Dec 17, 2026). */
test('F-54, F-66: a date typed in Book a private is used once, when the typing stops, with the digits as typed', async () => {
  const src = page.match(/function dateTyped\(inp,use\)\{[\s\S]*?\n {2}inp\.onblur=[^\n]*\n/);
  assert.ok(src, 'dateTyped is on the page');
  const dateTyped = new Function(src[0] + ';return dateTyped')();
  assert.ok(page.includes("dateTyped(document.getElementById('bk-date'),"), 'the private sheet uses it');
  const used = []; const inp = { value: '2026-12-21' };
  dateTyped(inp, (v) => used.push(v));
  // typing 12/18/2026: the browser reports a date after nearly every key
  for (const v of ['2026-01-21', '2026-12-21', '2026-12-01', '2026-12-18', '0002-12-18', '0020-12-18', '0202-12-18', '2026-12-18']) {
    inp.onkeydown({ key: '1' }); inp.value = v; inp.onchange();
  }
  assert.deepEqual(used, [], 'nothing is used while the keys are still coming');
  await new Promise((r) => setTimeout(r, 1000));
  assert.deepEqual(used, ['2026-12-18']);
  // a day picked in the calendar pop-up (no keys) is used at once
  inp.value = '2026-12-22'; inp.onchange();
  assert.deepEqual(used, ['2026-12-18', '2026-12-22']);
  // Enter or leaving the box ends the typing without the wait
  inp.onkeydown({ key: '2' }); inp.value = '2026-12-23'; inp.onchange(); inp.onkeydown({ key: 'Enter' });
  inp.onkeydown({ key: '2' }); inp.value = '2026-12-24'; inp.onchange(); inp.onblur();
  assert.deepEqual(used.slice(2), ['2026-12-23', '2026-12-24']);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(used.length, 4, 'and it is not used a second time');
});

test('F-86: choosing another child puts the calendar back on this month', () => {
  assert.ok(page.includes("if(SEL!==b.dataset.sel){CALMON='';CALSEL='';MKMODE=false}"));
});

test('F-60: the Reports page names the player; F-61: no Back button on the sign-in page', () => {
  assert.ok(page.includes(`<h2>\${repWho?esc(repWho)+"'s reports":'Reports'}</h2>`));
  assert.ok(page.includes("b.classList.toggle('on',!!me&&("));
});

test('F-12: the court e-mail has an add-to-calendar link with the right hours in Eastern time, and the way back to the app', () => {
  const SCHED = require('../lib/schedule'); const u = SCHED.calLink('2026-12-22', 7, 60, 'Court 1');
  assert.ok(u.startsWith('https://calendar.google.com/calendar/render?action=TEMPLATE'));
  assert.ok(u.includes('dates=20261222T070000/20261222T080000')); assert.ok(u.includes('ctz=America/New_York')); assert.ok(u.includes(encodeURIComponent('Court 1')));
  assert.ok(SCHED.calLink('2026-12-22', 16.5, 90, '').includes('dates=20261222T163000/20261222T180000'));
});
