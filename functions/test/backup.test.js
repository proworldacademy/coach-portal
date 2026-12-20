'use strict';
/* The full backup, part 1 (owner, Dec 20, 2026; the project page claude/backup-plan.md). */
const test = require('node:test'); const assert = require('node:assert');
const { fakeDb } = require('./fake-db');
const B = require('../lib/backup'); const D = require('../lib/drivecopy');

/* a stand-in for the bucket: { name: bytes } */
function fakeBucket(objs, updated) {
  const file = (name) => ({ name, metadata: { size: String((objs[name] || '').length), updated: (updated && updated[name]) || '2026-12-20T09:41:00Z' }, download: async () => [Buffer.from(objs[name])], save: async (text) => { objs[name] = text; }, delete: async () => { delete objs[name]; } });
  return { objs, file, getFiles: async (q) => { q = q || {}; let names = Object.keys(objs).sort(); if (q.prefix) names = names.filter((n) => n.startsWith(q.prefix)); if (q.delimiter) { const pre = new Set(); names.forEach((n) => { const i = n.indexOf('/'); if (i > 0) pre.add(n.slice(0, i + 1)); }); return [[], null, { prefixes: Array.from(pre) }]; } return [names.map(file)]; } };
}
/* a stand-in for Drive */
function fakeDrive() { let n = 0; const items = {}; return { items, list: async (parent) => Object.values(items).filter((x) => x.parent === parent), mkdir: async (parent, name) => { const id = 'd' + (++n); items[id] = { id, name, parent, mimeType: 'application/vnd.google-apps.folder' }; return { id, name }; }, put: async (parent, name, bytes) => { const id = 'f' + (++n); items[id] = { id, name, parent, mimeType: 'file', size: bytes.length }; return { id }; }, about: async (id) => { if (id === 'missingfolder1') { const e = new Error('not found'); e.status = 404; throw e; } return { id, name: 'ProWorld Backups', mimeType: 'application/vnd.google-apps.folder' }; }, path(id) { const out = []; let x = items[id]; while (x) { out.unshift(x.name); x = items[x.parent]; } return out.join('/'); } }; }

test('what is kept: the newest 30, plus the first of each month for a year', () => {
  const names = []; for (let d = 0; d < 120; d++) names.push('accounts/' + new Date(Date.UTC(2026, 11, 20) - d * 86400000).toISOString().slice(0, 10) + '.json');
  const gone = B.toPrune(names, 30, 12); const kept = names.filter((n) => !gone.includes(n));
  assert.equal(kept.filter((n) => n >= 'accounts/2026-11-21').length, 30);
  for (const first of ['accounts/2026-11-01.json', 'accounts/2026-10-01.json', 'accounts/2026-09-01.json']) assert.ok(kept.includes(first), first);
  assert.ok(gone.includes('accounts/2026-10-15.json')); assert.deepEqual(B.toPrune(['notes.txt'], 30, 12), [], 'a file with no date is never pruned');
});

test('the accounts list: who can sign in, never a password; the Dashboard state says what is behind', async () => {
  const b = fakeBucket({ '2026-12-20T09-40-07/all.overall_export_metadata': 'x', '2026-12-20T09-40-07/out-0': 'abcdef', '2026-12-19T09-40-07/out-0': 'not finished', 'code/coach-portal/2026-12-20-abc1234.bundle': 'bundle' });
  const auth = { listUsers: async () => ({ users: [{ uid: 'u1', email: 'a@x.test', emailVerified: true, passwordHash: 'SECRET', providerData: [{ providerId: 'password' }], metadata: { creationTime: 'c', lastSignInTime: 'l' } }] }) };
  const now = Date.parse('2026-12-20T12:00:00Z');
  const r = await B.accounts(null, { auth, bucket: b, now }); assert.deepEqual(r, { file: 'accounts/2026-12-20.json', count: 1 });
  assert.ok(!b.objs['accounts/2026-12-20.json'].includes('SECRET')); assert.ok(b.objs['accounts/2026-12-20.json'].includes('a@x.test'));
  const st = await B.state(fakeDb({}), { bucket: b, now });
  const by = Object.fromEntries(st.parts.map((p) => [p.id, p]));
  assert.equal(by.database.late, false); assert.equal(by.database.at, Date.parse('2026-12-20T09:40:07Z')); assert.equal(by.accounts.late, false); assert.equal(by.code.late, false);
  assert.equal(by.drive.late, true); assert.match(by.drive.note, /not connected yet/); assert.deepEqual(st.late, ['Stripe (catalog nightly, customers monthly)', 'Copy in Google Drive']);
  const old = await B.state(fakeDb({}), { bucket: b, now: now + 3 * 86400000 }); assert.ok(old.late.includes('Database'), 'a database copy older than 30 hours is behind');
});

test('the copy to Drive: nothing until an owner gives the folder; then each file once, in its place; nothing twice', async () => {
  const b = fakeBucket({ '2026-12-20T09-40-07/all.overall_export_metadata': 'm', '2026-12-20T09-40-07/all_namespaces/all_kinds/output-0': 'data', '2026-12-19T09-40-07/output-0': 'half a night, never finished', 'accounts/2026-12-20.json': '{}', 'code/coach-portal/2026-12-20-abc1234.bundle': 'bundle', 'other/skip.txt': 'x' });
  const db = fakeDb({}); const drive = fakeDrive();
  assert.deepEqual(await D.run(db, { bucket: b, drive }), { on: false });
  await assert.rejects(() => D.connect(db, { email: 'c@x.test' }, { folder: 'x' }), /Owners only/);
  const bad = await D.connect(db, { owner: true }, { folder: 'https://drive.google.com/drive/folders/missingfolder1' }, { token: { token: 't', email: 'engine@x.iam' }, drive });
  assert.equal(bad.on, false); assert.match(bad.problem, /cannot see that folder/); assert.equal(bad.account, 'engine@x.iam');
  const ok = await D.connect(db, { owner: true, email: 'o@x.test' }, { folder: 'https://drive.google.com/drive/folders/ROOTfolder123?usp=sharing' }, { token: { token: 't', email: 'engine@x.iam' }, drive });
  assert.equal(ok.on, true); assert.equal(ok.folder, 'ROOTfolder123');
  const vids = fakeBucket({ 'clips/p1/forehand.mp4': 'video', 'clips/_selftest/x.mp4': 'no' });
  const r1 = await D.run(db, { bucket: b, videoBucket: vids, drive, now: 5 }); assert.equal(r1.copied, 7); assert.equal(r1.skipped, 0);
  const paths = Object.values(drive.items).filter((x) => x.mimeType === 'file').map((x) => drive.path(x.id)).sort();
  assert.deepEqual(paths, ['Code/coach-portal/2026-12-20-abc1234.bundle', 'Database/2026-12-20T09-40-07/all.overall_export_metadata', 'Database/2026-12-20T09-40-07/all_namespaces/all_kinds/output-0', require('../lib/restoreguide').NAME, require('../lib/restoreguide').SETTINGS_NAME, 'Sign-in accounts/2026-12-20.json', 'Videos/p1/forehand.mp4']);
  const r2 = await D.run(db, { bucket: b, videoBucket: vids, drive, now: 6 }); assert.equal(r2.copied, 0); assert.equal(r2.skipped, 7);
  assert.equal(db._docs.get('settings/backupState').driveAt, 6);
  assert.equal(D.folderId('https://drive.google.com/drive/u/0/folders/0ALSGB4rBAV1-Uk9PVA'), '0ALSGB4rBAV1-Uk9PVA'); assert.equal(D.folderId('hello'), '');
});

test('the pieces are wired: routes for owners only, the nightly jobs, the code copy on publish, the Dashboard section', () => {
  const read = (f) => require('fs').readFileSync(require('path').join(__dirname, '..', '..', f), 'utf8');
  const src = read('functions/index.js');
  for (const r of ["'GET /admin/backup/state'", "'POST /admin/backup/drive'", "'POST /admin/backup/drive/run'"]) assert.match(src, new RegExp("route === " + r.replace(/[/]/g, '\\/') + "\\) \\{ if \\(!who\\.owner\\)"), r);
  assert.ok(src.includes('DRIVECOPY.connect(ctx.db, who, b)'), 'the route hands over what was sent (b), as every other route does');
  assert.ok(src.includes('exports.backupToDrive = onSchedule(') && src.includes('BACKUP.accounts('));
  const y = read('.github/workflows/publish.yml'); assert.ok(y.includes('git bundle create') && y.includes('fetch-depth: 0') && y.includes('code/coach-portal/'));
  const h = read('index.html'); assert.ok(h.includes('id="backup-sec"') && h.includes('api("backup/state")'));
});

test('the other repositories: a bundle is taken only with GitHub\'s own signed token, from a listed repository, from main', async () => {
  const crypto = require('crypto'); const C = require('../lib/codedrop');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = Object.assign(publicKey.export({ format: 'jwk' }), { kid: 'k1', alg: 'RS256', use: 'sig' });
  const u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); const now = Date.parse('2026-12-20T21:00:00Z');
  const tokenOf = (claims, key) => { const body = u({ alg: 'RS256', kid: 'k1', typ: 'JWT' }) + '.' + u(Object.assign({ iss: C.ISSUER, aud: C.AUDIENCE, exp: Math.floor(now / 1000) + 300, repository_owner: 'proworldacademy', repository: 'proworldacademy/proworld-concierge', ref: 'refs/heads/main', sha: 'abc1234def' }, claims)); return body + '.' + crypto.createSign('RSA-SHA256').update(body).sign(key || privateKey).toString('base64url'); };
  const objs = {}; const bucket = { file: (name) => ({ save: async (bytes) => { objs[name] = bytes.length; } }) }; const deps = { keys: [jwk], now, bucket };
  const bundle = Buffer.concat([Buffer.from('# v2 git bundle\n'), Buffer.alloc(200, 1)]);
  const ok = await C.take({ authorization: 'Bearer ' + tokenOf({}) }, bundle, deps);
  assert.deepEqual(ok, { ok: true, file: 'code/proworld-concierge/2026-12-20-abc1234.bundle', bytes: bundle.length }); assert.equal(objs[ok.file], bundle.length);
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(() => C.take({ authorization: 'Bearer ' + tokenOf({}, other) }, bundle, deps), /No valid token/);
  await assert.rejects(() => C.take({}, bundle, deps), /No valid token/);
  await assert.rejects(() => C.take({ authorization: 'Bearer ' + tokenOf({ repository: 'someone/else', repository_owner: 'someone' }) }, bundle, deps), /not on the backup list/);
  await assert.rejects(() => C.take({ authorization: 'Bearer ' + tokenOf({ repository: 'proworldacademy/coach-portal' }) }, bundle, deps), /not on the backup list/);
  await assert.rejects(() => C.take({ authorization: 'Bearer ' + tokenOf({ ref: 'refs/heads/try' }) }, bundle, deps), /main branch/);
  await assert.rejects(() => C.take({ authorization: 'Bearer ' + tokenOf({ aud: 'something-else' }) }, bundle, deps), /No valid token/);
  await assert.rejects(() => C.take({ authorization: 'Bearer ' + tokenOf({ exp: Math.floor(now / 1000) - 5 }) }, bundle, deps), /No valid token/);
  await assert.rejects(() => C.take({ authorization: 'Bearer ' + tokenOf({}) }, Buffer.alloc(300, 2), deps), /not a git bundle/);
  assert.equal(Object.keys(objs).length, 1, 'nothing was written by a refused request');
  const big = { file: (name) => ({ createResumableUpload: async () => ['https://storage.example/upload/' + name] }) };
  const st = await C.start({ authorization: 'Bearer ' + tokenOf({ repository: 'proworldacademy/proworld-marketing-dashboard' }) }, { keys: [jwk], now, bucket: big });
  assert.equal(st.file, 'code/proworld-marketing-dashboard/2026-12-20-abc1234.bundle'); assert.match(st.upload, /^https:\/\/storage\.example\/upload\/code\//);
  await assert.rejects(() => C.start({ authorization: 'Bearer ' + tokenOf({ ref: 'refs/heads/x' }) }, { keys: [jwk], now, bucket: big }), /main branch/);
});

test('the Stripe copy: the catalog every night, customers on the first run and on the 1st; read only; each kind pruned by itself', async () => {
  const X = require('../lib/stripeexport'); const calls = [];
  const list = (name, rows) => ({ list: (q) => { calls.push(name); return (async function* () { for (const r of rows) yield r; })(); }, create: () => { throw new Error('the backup never writes at Stripe'); } });
  const stripe = { products: list('products', [{ id: 'prod_1', name: 'U14' }]), prices: list('prices', [{ id: 'price_1', unit_amount: 98000 }]), coupons: list('coupons', []), promotionCodes: list('promos', []), customers: list('customers', [{ id: 'cus_1', email: 'a@x.test' }]), subscriptions: list('subs', [{ id: 'sub_1' }]), invoices: list('invoices', [{ id: 'in_1' }, { id: 'in_2' }]) };
  const b = fakeBucket({});
  const r1 = await X.run(stripe, { bucket: b, now: Date.parse('2026-12-20T10:00:00Z') });
  assert.deepEqual(r1, { day: '2026-12-20', catalog: 2, full: true, customers: 1, subscriptions: 1, invoices: 2 }, 'the first run takes everything');
  assert.deepEqual(Object.keys(b.objs).sort(), ['stripe/catalog-2026-12-20.json', 'stripe/customers-2026-12-20.json', 'stripe/invoices-2026-12-20.json', 'stripe/subscriptions-2026-12-20.json']);
  assert.ok(!/last4|\"card\":/.test(JSON.stringify(b.objs)));
  const r2 = await X.run(stripe, { bucket: b, now: Date.parse('2026-12-21T10:00:00Z') }); assert.equal(r2.full, false, 'a normal night: the catalog only');
  const r3 = await X.run(stripe, { bucket: b, now: Date.parse('2027-01-01T10:00:00Z') }); assert.equal(r3.full, true, 'the 1st of the month: everything');
  const names = []; for (let d = 0; d < 45; d++) names.push('stripe/catalog-' + new Date(Date.UTC(2026, 11, 20) - d * 86400000).toISOString().slice(0, 10) + '.json'); names.push('stripe/customers-2026-12-01.json', 'stripe/customers-2026-11-01.json');
  const gone = X.pruneList(names); assert.equal(gone.filter((n) => /customers/.test(n)).length, 0); assert.equal(names.length - gone.length, 30 + 1 + 2, '30 nightly catalogs, the first of November, and both customer lists');
  assert.deepEqual(D.placeOf('stripe/catalog-2026-12-20.json'), ['Stripe', 'catalog-2026-12-20.json']);
  const G = require('../lib/restoreguide'); assert.ok(/STRIPE_SECRET_KEY/.test(G.SETTINGS) && !/sk_live|sk_test|-----BEGIN/.test(G.SETTINGS), 'names only, never a value');
});
