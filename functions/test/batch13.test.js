'use strict';
/* Batch 13 of the Fix log (Dec 20, 2026): F-109 to F-113, the Admin page. */
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const AU = require('../lib/audit'); const RENEWALS = require('../lib/renewals');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');

test('F-109: asking which courts are held is a read, it writes nothing in the Activity log', () => {
  assert.ok(AU.READS.has('court-holds')); assert.equal(AU.WORDS['court-holds'], undefined);
  assert.equal(AU.describe('POST /admin/court-holds', { date: '2026-12-19' }, { holds: [] }), null);
});

test('F-110: Admin, Privates, Upcoming says "loading" or "did not load", and "No privates booked yet." only once the list is here', () => {
  assert.match(html, /FAMPV_ST==='failed'\?'<p class="muted" id="pv-upfail">The privates booked by families did not load\./);
  assert.match(html, /FAMPV_ST==='ok'\?'<p class="muted">No privates booked yet\.<\/p>':'<p class="muted" id="pv-uploading">Loading the privates booked by families…<\/p>'/);
  assert.match(html, /if\(FAMPV_ST==='loading'\)\{if\(then\)FAMPV_WAIT\.push\(then\);return\}/, 'a screen that asks during a fetch is redrawn when it lands');
});

test('F-111: the players list says "no parent on file" only after the contact card was read', () => {
  assert.match(html, /const who=p\.contactLoaded\?\(/); assert.match(html, /data-who="\$\{esc\(p\.id\)\}">Loading the parent…/);
  assert.match(html, /async function fillParents\(app\)/); assert.match(html, /\n  fillParents\(app\);/);
});

test('F-112: Front desk shows no count and no charge line before the roster arrived', () => {
  const fn = html.slice(html.indexOf('function renderDesk(app){'));
  const gate = fn.indexOf('if(DB.fs&&!(DB.ready&&DB.got.players))'); assert.ok(gate > 0 && gate < fn.indexOf('const dateStr=iso(TODAY)'));
  assert.match(html, /DB\.got\.players=true;rebuildPlayers\(\)/); assert.match(html, /DB\.got\.ledger=true;rerender\('ledger'\)/);
  assert.match(html, /Loading the payments…/);
});

test('F-113: Renewals says how many staff test plans it left out, and the two switches read as two sentences', () => {
  const subs = [{ id: 's1', status: 'active', test: true, player: 'Mia Marlowe', next: { date: '2027-01-01', cents: 300 } }, { id: 's2', status: 'active', test: true, player: 'Leo Marlowe' }, { id: 's3', status: 'canceled', test: true }];
  const a = RENEWALS.list(subs, [], '2026-12-20', {}); assert.equal(a.rows.length, 0); assert.equal(a.hiddenTests, 2);
  const b = RENEWALS.list(subs, [], '2026-12-20', { tests: true }); assert.equal(b.rows.length, 2); assert.equal(b.hiddenTests, 0);
  assert.match(html, /Family plans: approval is OFF/); assert.match(html, /Staff test plans: approval is OFF/);
  assert.ok(!html.includes('OFF for test plans</span>')); assert.match(html, /staff test plan\$\{j\.hiddenTests===1\?' is':'s are'\} not shown: tick/);
});
