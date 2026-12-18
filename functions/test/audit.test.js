/* R-030: every Admin action with who and when, so anyone can cover the desk. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const AU = require('../lib/audit');

const dee = { email: 'd@x.test', name: 'Dee Desk' };

test('an action is written with who, when, what in plain words and on whom', async () => {
  const db = fakeDb({});
  await AU.write(db, dee, 'POST /admin/credit', { player: 'p1', note: 'typed words that must not be kept', phone: '5615550101' }, { ok: true, name: 'Ana A' }, 1000);
  await AU.write(db, dee, 'POST /admin/walkin/decide', { id: 'w1', ok: false }, { ok: true, status: 'declined' }, 2000);
  const { lines } = await AU.list(db, dee, {});
  assert.deepEqual(lines.map((l) => [l.by, l.what, l.target, l.extra, l.at]), [['Dee Desk', 'Decided a free walk-in', 'w1', 'declined', 2000], ['Dee Desk', 'Added a make-up credit', 'Ana A', '', 1000]]);
  assert.ok(!JSON.stringify([...db._docs.values()]).includes('typed words')); assert.ok(!JSON.stringify([...db._docs.values()]).includes('5615550101'));
});

test('a question asked with POST is not an action; an unknown action is still logged by its path', async () => {
  const db = fakeDb({});
  assert.equal(await AU.write(db, dee, 'POST /admin/pbp/preview', {}, {}), null);
  assert.equal(await AU.write(db, dee, 'POST /admin/notices/count', {}, {}), null);
  await AU.write(db, dee, 'POST /admin/something/new', { id: 'x9' }, {}, 5);
  assert.deepEqual((await AU.list(db, dee, {})).lines.map((l) => l.what), ['Admin action: something/new']);
});

test('the page can note only the actions the log knows, in the log\\u2019s own words', async () => {
  const db = fakeDb({});
  await AU.note(db, dee, { kind: 'att-post', target: '2026-12-18 · After School 4:00 PM' }, 10);
  await assert.rejects(AU.note(db, dee, { kind: 'anything', target: 'x' }), (e) => e.code === 'kind');
  assert.deepEqual((await AU.list(db, dee, {})).lines.map((l) => [l.what, l.target]), [['Posted an attendance list', '2026-12-18 · After School 4:00 PM']]);
});

test('find by person, player or action', async () => {
  const db = fakeDb({});
  await AU.write(db, dee, 'POST /admin/credit', {}, { name: 'Ana A' }, 1); await AU.write(db, { email: 'g@x.test', name: 'Gil Front' }, 'POST /admin/refund', {}, { name: 'Ben B' }, 2);
  assert.equal((await AU.list(db, dee, { q: 'ana' })).lines.length, 1);
  assert.equal((await AU.list(db, dee, { q: 'gil' })).lines[0].what, 'Refunded a charge');
  assert.equal((await AU.list(db, dee, { q: 'refund' })).total, 1);
});

test('every Admin action of the engine has plain words or is a known read', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const routes = [...new Set([...src.matchAll(/route === 'POST \/admin\/([^']+)'/g)].map((m) => m[1]))];
  const bare = routes.filter((r) => !AU.WORDS[r] && !AU.READS.has(r) && !r.startsWith('test/'));
  assert.deepEqual(bare, [], 'give these words in audit.js: ' + bare.join(', '));
  assert.ok(src.includes("if (req.method === 'POST') res.__audit = (out) => AUDIT.write(ctx.db, who, route, b, out);"));
});

test('the Admin page: the log button on Front desk, and the list actions are noted', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
  for (const s of ['data-al-open>Activity log</button>', "actNote('att-post'", "actNote('att-reopen'", "/api/admin/activity?limit=150"]) assert.ok(html.includes(s), s);
});

test('App Testing, row 228: a player named by id is written by name', async () => {
  const db = fakeDb({ 'players/new-leo-m': { name: 'Leo Marlowe' } });
  await AU.write(db, dee, 'POST /admin/credit', { player: 'new-leo-m' }, { ok: true }, 1);
  await AU.write(db, dee, 'POST /admin/credit', { player: 'gone-id' }, { ok: true }, 2);
  assert.deepEqual((await AU.list(db, dee, {})).lines.map((l) => l.target), ['gone-id', 'Leo Marlowe']);
});
