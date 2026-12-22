'use strict';
/* Fix log, Dec 21, 2026: F-139 (the coach portal's "Find a player"). F-135 (Admin, Privates) was published from another pull request (408). */
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');

test('F-139: the open "Find a player" list sits above the page, so every name on it takes the click', () => {
  const main = Number((/\nmain\{position:relative;z-index:(\d+)/.exec(portal) || [])[1]); const open = Number((/\.wrap\.frame\.finding\{z-index:(\d+)\}/.exec(portal) || [])[1]);
  assert.ok(main > 0 && open > main, 'the bar with the open list is above the page');
  assert.match(portal, /r\.hidden = false; \{ const f = r\.closest\('\.frame'\); if \(f\) f\.classList\.add\('finding'\); \}/, 'raised when the list opens');
  assert.match(portal, /function closeResults\(\) \{[^\n]*classList\.remove\('finding'\)/, 'and put back when it closes');
});

test('F-139: Enter in "Find a player" opens the first name the person may open', () => {
  assert.match(portal, /ev\.key !== 'Enter' \|\| !ev\.target \|\| ev\.target\.id !== 'q'\) return; const first = \$\('#results button\[data-go\]'\); if \(!first\) return; ev\.preventDefault\(\); ev\.target\.blur\(\); first\.click\(\);/);
});
