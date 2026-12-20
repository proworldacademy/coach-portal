'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');

/* Row 281 (owner, Dec 18, 2026): the clean look of Admin, approved from the mockup. Beside the old look, with a switch; nothing removed. */
test('Admin clean look: a switch, on by default, and the old look is still all there', () => {
  assert.match(html, /function cleanKept\(\)\{try\{return localStorage\.getItem\(CLEAN_KEY\)!=='0'/); assert.match(html, /id="cl-switch"/); assert.match(html, /Switch to the old look/);
  for (const old of ['data-live="portal"', 'data-live="credit"', 'data-live="test-renew"', 'data-live="test-remind"', 'data-live="hold"', 'data-live="cancel"', 'data-live="resume"', 'id="m-buy"', 'id="m-hold"', 'id="m-ledger"', 'id="pd-comp-yes"', 'id="pd-comp-no"', '>History</p>']) assert.ok(html.includes(old), 'the old look still draws ' + old);
});
test('Admin clean look: the player list opens on All with an empty search the browser does not fill, and the filters carry counts', () => {
  assert.match(html, /if\(cleanKept\(\)\)\{state\.playersFilter='all';state\.playersQ=''\}/);
  assert.match(html, /type="search" name="pw-find-player" autocomplete="off"/); assert.match(html, /\$\{CL\?' · '\+state\.players\.filter\(p=>pfIs\(p,k\)\)\.length:''\}/);
});
test('Admin clean look: the plan rows regroup the same buttons (Player, Sessions, More, Test tools), Cancel at month end last', () => {
  const fn = html.slice(html.indexOf('function cleanRows(body){'), html.indexOf('function cleanCard(pid,p){'));
  assert.match(fn, /mkMenu\('Test tools','test','Test tools',tests\)/); assert.match(fn, /\/\^test-\//); assert.match(fn, /cancel\.classList\.add\('danger'\);rest\.push\(cancel\)/); assert.match(fn, /'More actions'/);
  assert.ok(!/innerHTML\s*=\s*`[^`]*data-live/.test(fn), 'it moves the buttons the old look drew; it draws no action button of its own');
  assert.match(html, /if\(cleanOn\(\)\)\{cleanRows\(body\);cleanLive\(note,body\)\}\n  body\.querySelectorAll\('\[data-open\]'\)/);
});
test('Admin clean look: the player card has a decision box with real buttons, then Plan, Contact, Money, and History folded', () => {
  const fn = html.slice(html.indexOf('function cleanCard(pid,p){'), html.indexOf('function slugId(s){'));
  const order = ['Needs a decision', 'Plan and sessions', 'Contact and texts', "sec('Money')", 'History · '].map((t) => fn.indexOf(t)); assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), 'in that order');
  assert.match(fn, /c\.status==='needs_approval'/); assert.match(fn, /yes\.className='btn sm'/); assert.match(fn, /mk\('details'\)/); assert.match(fn, /hold\.classList\.add\('pc-hold'\)/);
  assert.match(html, /if\(cleanOn\(\)\)cleanCard\(pid,p\);\n  smsPlayerBlock\(pid\);/);
});
test('Admin clean look: words the browser writes into the search box while nobody types there are not a search', () => {
  assert.match(html, /if\(cleanOn\(\)&&document\.activeElement!==\$\('#pq'\)\)\{\$\('#pq'\)\.value=state\.playersQ\|\|'';return\}/);
  assert.ok(!/type="password" autocomplete="off"/.test(html), 'the key boxes say new-password, so the browser does not treat the page as a sign-in form');
});
test('Admin clean look: the page follows the mockup: tabs (Plans, Players, To charge, More), the settings under one button, nothing removed', () => {
  const fn = html.slice(html.indexOf('function cleanPage(app){'), html.indexOf('function cleanRows(body){'));
  for (const t of ["['plans','Plans']", "'Players · '", "'To charge <span", "['more','More']", "'Program ▾'", "clMenu(acts,'Settings'"]) assert.ok(fn.includes(t), t);
  assert.ok(!/\.remove\(\)/.test(fn), 'parts are moved or hidden under a tab, never removed');
  assert.match(html, /if\(cleanOn\(\)\)cleanPage\(app\);/);
});
test('Admin clean look: tightened to the mockup (short rows, outlined row buttons, Actions heading, title without the full stop)', () => {
  assert.match(html, /\.cl-page \.hero h1\{font-size:clamp\(38px/);
  assert.match(html, /\.cl-page \.cl-acts>\.btn\{border:1px solid/);
  assert.ok(html.includes("th.textContent='Actions'"));
});
test('Admin clean look: the player list row and the Admin menu follow the mockup; the old row is still drawn in the old look', () => {
  assert.ok(html.includes('if(CL)return cleanListRow(p,P,att,nc);return `<tr class="click" data-pid'));
  const fn = html.slice(html.indexOf('function cleanListRow('), html.indexOf('function renderPlayers(app){'));
  for (const t of ['p.parent', 'p.phone', 'p.coach', 'p.level', 'planText(p)', 'pills(p)']) assert.ok(fn.includes(t), t);
  assert.match(html, /body\.cl-on \.tabs button\[aria-current="page"\]/);
});

/* Owner, Dec 20, 2026 (Changelog row 402): 'Switch to the old look' shows to the two owners only, for testing. */
function lookFns(ctx, kept) {
  const src = html.slice(html.indexOf('function lookOwner(){'), html.indexOf('function cleanSet(on){'));
  const store = { v: kept }; const state = { playersFilter: 'hold', playersQ: 'x' };
  const f = new Function('window', 'localStorage', 'state', 'CLEAN_KEY', src + ';return {lookOwner,cleanOn,lookSettle}');
  const out = f({ PWCTX: ctx }, { getItem: () => store.v, removeItem: () => { store.v = null; } }, state, 'pw-admin-clean');
  return Object.assign(out, { store, state });
}
test('Old look: only an owner can be on it; the front desk, a director and an owner looking as someone else always get the new look', () => {
  assert.equal(lookFns({ owner: true }, '0').cleanOn(), false, 'an owner who switched keeps the old look');
  assert.equal(lookFns({ owner: true }, null).cleanOn(), true);
  for (const ctx of [{ owner: false, admin: true }, { owner: false, desk: true }, { director: true }, {}, undefined]) assert.equal(lookFns(ctx, '0').cleanOn(), true, 'new look for ' + JSON.stringify(ctx));
});
test('Old look: a staff browser that had switched to it is put back on the new look, with the list on All', () => {
  const k = lookFns({ owner: false, desk: true }, '0'); k.lookSettle(); assert.equal(k.store.v, null); assert.deepEqual(k.state, { playersFilter: 'all', playersQ: '' });
  const o = lookFns({ owner: true }, '0'); o.lookSettle(); assert.equal(o.store.v, '0', 'an owner keeps the choice'); assert.equal(o.state.playersFilter, 'hold');
});
test('Old look: the switch is drawn for an owner only and does nothing for anyone else', () => {
  assert.match(html, /\$\{lookOwner\(\)\?`<p style="margin:0 0 4px"><button type="button" class="cl-switch" id="cl-switch">/); assert.match(html, /Owners only, for testing\./);
  assert.match(html, /if\(cs\)cs\.onclick=\(\)=>\{if\(!lookOwner\(\)\)return;cleanSet\(/); assert.match(html, /window\.PWCTX=ctx;lookSettle\(\);/);
});

/* Owner, Dec 20, 2026 (Changelog row 402): Admin cannot post attendance for a day that has not come. */
test('Attendance: a day that has not come has no Post button and cannot be posted; today and past days can', () => {
  const src = html.slice(html.indexOf('function attFuture(dateStr){'), html.indexOf('function postSheet(sheet,sess){'));
  const attFuture = new Function('iso', 'TODAY', src + ';return attFuture')(() => '2026-12-20', null);
  assert.equal(attFuture('2026-12-21'), true); assert.equal(attFuture('2027-01-02'), true); assert.equal(attFuture('2026-12-20'), false); assert.equal(attFuture('2026-12-19'), false);
  assert.match(html, /function postSheet\(sheet,sess\)\{\n  if\(attFuture\(sheet\.date\)\)\{toast\(ATT_FUTURE\);return null\}/, 'the post itself refuses, not only the button');
  assert.match(html, /attFuture\(sheet\.date\)\?`<span class="muted mini" data-att-future>\$\{ATT_FUTURE\}<\/span>/);
  assert.match(html, /const doPost=\(\)=>\{if\(!postSheet\(sheet,sess\)\)return;save\(\);/, 'a refused post writes nothing and tells nobody');
  assert.match(html, /A planned absence is marked with Not coming\./);
});
