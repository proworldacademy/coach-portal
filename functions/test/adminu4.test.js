'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');

/* Owner, Dec 18, 2026: "Tots is back, and it is now called U4." The Admin page says U4 too; the program's key stays `tots`, so no player, plan or roster line moves. */
test('Admin: the program for ages 2 to 4 is called U4, nothing on the page says Tots', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
  assert.match(html, /\{id:'tots',name:'U4',short:'U4',cls:'U10'[^\n]*ages:'Ages 2–4'/);
  assert.match(html, /ProWorld U4: first racquet/);
  assert.ok(!/Tots|TOTS/.test(html), 'no visible "Tots" left');
  assert.match(html, /programs:\['u10path','u10adv','tots'\]/, 'the key is unchanged, so the 4:30 PM group still holds these players');
});
