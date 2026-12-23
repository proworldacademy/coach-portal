/* F-176 (Dec 23, 2026): Admin, Parent news stopped with "Cannot read properties of undefined (reading 'some')". Two answers lived at
   'GET /admin/notices'; the first one in the file (a list no screen reads) always won, so the notifications panel got the wrong shape.
   Rule: the parents' notifications are the only answer at that address, and the panel says so in plain words if the answer is not a list. */
'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8');
const PANEL = fs.readFileSync(path.join(__dirname, '../../backend/notices.js'), 'utf8');

test('F-176: GET /admin/notices has one answer, the parents\' notifications', () => {
  const hits = SRC.split('\n').filter((l) => /^\s*if \(route === 'GET \/admin\/notices'\)/.test(l));
  assert.equal(hits.length, 1);
  assert.match(hits[0], /NOTICES\.list\(ctx\.db, who\)/);
});
test('F-176: the panel does not stop on an answer without templates', () => {
  assert.match(PANEL, /Array\.isArray\(o\.templates\)/);
  assert.match(PANEL, /The notifications did not load\. Reload the page\./);
});
