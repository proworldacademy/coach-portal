'use strict';
/* Fix log, Dec 21, 2026: F-139 (the coach portal's "Find a player") and F-135 (Admin, Privates). */
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
const admin = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');

test('F-139: the open "Find a player" list sits above the page, so every name on it takes the click', () => {
  const main = Number((/\nmain\{position:relative;z-index:(\d+)/.exec(portal) || [])[1]); const open = Number((/\.wrap\.frame\.finding\{z-index:(\d+)\}/.exec(portal) || [])[1]);
  assert.ok(main > 0 && open > main, 'the bar with the open list is above the page');
  assert.match(portal, /r\.hidden = false; \{ const f = r\.closest\('\.frame'\); if \(f\) f\.classList\.add\('finding'\); \}/, 'raised when the list opens');
  assert.match(portal, /function closeResults\(\) \{[^\n]*classList\.remove\('finding'\)/, 'and put back when it closes');
});

test('F-139: Enter in "Find a player" opens the first name the person may open', () => {
  assert.match(portal, /ev\.key !== 'Enter' \|\| !ev\.target \|\| ev\.target\.id !== 'q'\) return; const first = \$\('#results button\[data-go\]'\); if \(!first\) return; ev\.preventDefault\(\); ev\.target\.blur\(\); first\.click\(\);/);
});

test('F-135: Admin, Privates, Upcoming cannot stay on "Loading…": a time limit, and a redraw whenever the list lands', () => {
  assert.match(admin, /Promise\.race\(\[liveApi\('\/api\/admin\/family-privates'\),new Promise\(\(_,no\)=>setTimeout\(\(\)=>no\(new Error\('timeout'\)\),FAMPV_LIMIT\)\)\]\)/);
  const limit = Number((/const FAMPV_LIMIT=(\d+);/.exec(admin) || [])[1]); assert.ok(limit >= 5000 && limit <= 30000);
  assert.match(admin, /if\(state\.view==='privates'&&FAMPV_DRAW\)\{try\{FAMPV_DRAW\(\)\}catch\(e\)\{\}\}/, 'Privates is redrawn when an answer lands, whoever asked');
  assert.match(admin, /FAMPV_DRAW=draw;draw\(\);loadFamPv\(\);/);
  assert.match(admin, /\.catch\(\(\)=>\{FAMPV=FAMPV\|\|\[\];FAMPV_ST='failed'/, 'a request that gives up shows "did not load, Try again"');
});

test('F-135: the ticket shows no price before a coach is picked', () => {
  assert.match(admin, /seeMoney\?\(PV\.coach\?`<div class="pv-pay \$\{pay2\.k\}"><b>\$\{money\(pr\.total\)\}<\/b>\$\{esc\(pay2\.t\)\}<\/div>`:`<div class="pv-pay"><b>—<\/b>Pick a coach to see the price<\/div>`\):''/);
});
