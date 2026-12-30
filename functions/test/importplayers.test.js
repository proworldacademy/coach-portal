/* Dec 29, 2026: a data file brings back a player's coaching fields and never writes over a plan or a payment. */
'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8'); const SRC = read('portal/index.html');
const from = SRC.indexOf('const IMPORT_EDIT'); const block = SRC.slice(from, SRC.indexOf('async function doImport', from));
const { importPlayer, IMPORT_EDIT, IMPORT_NEW } = new Function(block + '; return { importPlayer, IMPORT_EDIT, IMPORT_NEW };')();
const FILE = { name: 'Mila Testerson', group: 'u10', coach: 'Kim', status: 'active', mondayId: '9', purchases: [{ kind: 'pack' }], enroll: { program: 'u10path', days: ['Mon'], subscription: 'sub_x', monthly: 100 } };
test('a player still here: coaching fields only', () => { assert.deepEqual(importPlayer(FILE, true), { name: 'Mila Testerson', group: 'u10', coach: 'Kim', status: 'active' }); });
test('a player who is gone: the basics and the program, no subscription', () => { assert.deepEqual(importPlayer(FILE, false), { name: 'Mila Testerson', group: 'u10', coach: 'Kim', status: 'active', enroll: { program: 'u10path', days: ['Mon'] } }); });
test('every field the import writes is allowed by the database rules', () => {
  const R = read('firestore.rules'); const lists = [...R.matchAll(/hasOnly\(\[([^\]]+)\]\)/g)].map((m) => m[1].match(/'(\w+)'/g).map((x) => x.slice(1, -1)));
  const edit = lists.find((l) => l.includes('sex') && !l.includes('enroll')); const add = lists.find((l) => l.includes('sex') && l.includes('enroll'));
  IMPORT_EDIT.forEach((k) => assert.ok(edit.includes(k), k)); IMPORT_NEW.forEach((k) => assert.ok(add.includes(k), k));
});
