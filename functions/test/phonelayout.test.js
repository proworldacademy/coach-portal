/* The phone layout rules from the Dec 23, 2026 audit (F-171 to F-174). They are read from the pages themselves, so a later change
   that brings a fault back fails here. */
'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
const DESIGN = read('shared/design.js'); const FAMILY = read('family/index.html'); const ENROLL = read('enroll/index.html'); const PRICES = read('prices/index.html');

test('F-172: in a family\'s view on a phone the Viewing-as bar has its own line, and the page and the sheets start under it', () => {
  assert.match(DESIGN, /classList\.toggle\("pw-va", !!\(v && v\.kind === "client"\)\)/);
  assert.match(DESIGN, /html\.pw-va #pw-viewing\{top:0;left:0;right:0;/);
  assert.match(DESIGN, /html\.pw-va body\{padding-top:38px\}/);
  assert.match(DESIGN, /html\.pw-va \.ch-chat\{top:38px\}/);
  // one rule for every client page: the pages no longer place the bar themselves
  assert.doesNotMatch(FAMILY, /#pw-viewing\{/); assert.doesNotMatch(ENROLL, /#pw-viewing\{/);
});
test('F-174: the booking button sticks to the bottom only when there is something to confirm', () => {
  assert.match(FAMILY, /\.ch-bk \.go\.idle\{position:static/);
  assert.match(FAMILY, /<div class="go\$\{bkReady\(\)\|\|BK\.busy\?'':' idle'\}">/);
  assert.match(FAMILY, /<div class="go\$\{ready\|\|RT\.busy\?'':' idle'\}">/);
});
test('F-173: camp days are an even grid on a phone, and the prices search hint fits its box', () => {
  assert.match(ENROLL, /\.chips\.days\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)\}/);
  assert.match(PRICES, /placeholder="Search prices"/);
});
test('F-171: the Your enrollment panel is not shown on a phone while nothing is picked', () => {
  assert.match(ENROLL, /\.summary\.none\{display:none\}/);
  assert.match(ENROLL, /\$\{has\?'':' none'\}" id="summary"/);
});
test('F-174: on a phone the back arrow sits in the menu\'s row, and the page fades out behind a solid menu', () => {
  assert.match(FAMILY, /body\.has-coachbar\.has-back \.pw-coachbar\{left:74px\}/);
  assert.match(FAMILY, /classList\.toggle\('has-back',b\.classList\.contains\('on'\)\)/);
  assert.match(FAMILY, /body\.has-coachbar::after\{[^}]*pointer-events:none/);
});
