const test = require('node:test'); const assert = require('node:assert/strict');
const { faces } = require('../lib/coachface'); const { fakeDb } = require('./fake-db');
test('R-049: a coach face is found by first name; two coaches with one first name get none; no photo, no face', async () => {
  const ph = 'data:image/jpeg;base64,AAAA';
  const db = fakeDb({ 'staff/alex@example.com': { name: 'Álex Stone', active: true }, 'staff/robin@example.com': { name: 'Robin Vale', active: true }, 'staff/sam1@example.com': { name: 'Sam One', active: true }, 'staff/sam2@example.com': { name: 'Sam Two', active: true }, 'staff/old@example.com': { name: 'Kim Gone', active: false },
    'teamState/profiles': { v: 1, p: { 'alex@example.com': { photo: ph }, 'sam1@example.com': { photo: ph }, 'old@example.com': { photo: ph }, 'robin@example.com': { color: 'lime' } } } });
  assert.deepEqual((await faces(db, ['Alex', 'Robin', 'Sam', 'Kim', 'Nobody'])).faces, { alex: ph });
  assert.deepEqual((await faces(db, [])).faces, {});
});
