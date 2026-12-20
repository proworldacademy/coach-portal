/* The nightly copy of the database (Antonio, Oct 24: "a scheduled export to a bucket is cheap insurance").
   Every night at 04:40 ET the whole Firestore database is exported to the bucket proworld-coach-portal-backups
   (one folder per night, kept 90 days by the bucket's own lifecycle rule). Restoring is one command:
   gcloud firestore import gs://proworld-coach-portal-backups/<folder>. The export runs with the engine's own service
   account, so nothing here needs a key. Owners can see the last runs from the backend (GET /api/admin/backup).

   THE FULL BACKUP (owner, Dec 20, 2026: "If GitHub disappears tomorrow, we literally have everything in Google Drive and we can start
   all over again"; spec: the project page claude/backup-plan.md). Part 1, built Dec 20:
   • the database, every night (as before);
   • the list of sign-in accounts, every night, as accounts/<day>.json (who can sign in; never a password);
   • the code, on every merge to main, as code/<repo>/<day>-<commit>.bundle, written by the publish workflow;
   • all of it copied to the owners' Google Drive folder every night by lib/drivecopy.js, once an owner has connected the folder.
   The bucket deletes the nightly database folders after 90 days by itself. The accounts lists and the code copies are pruned here:
   the newest 30, plus the first of each month for a year. */
'use strict';
const { v1 } = require('@google-cloud/firestore');
const { Storage } = require('@google-cloud/storage');

const PROJECT = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'proworld-coach-portal';
const BUCKET = `${PROJECT}-backups`;
const KEEP_DAYS = 90;

const DAY = 86400000;
const NIGHT = /^20\d\d-\d\d-\d\dT/;   // a nightly database folder: 2026-12-20T09-40-07

/* the bucket's own 90-day rule covers the nightly database folders only, so the code and the accounts lists are never swept away by it */
const LIFECYCLE = { rule: [{ action: { type: 'Delete' }, condition: { age: KEEP_DAYS, matchesPrefix: ['20'] } }] };
async function ensureBucket(storage) {
  const b = storage.bucket(BUCKET);
  const [exists] = await b.exists();
  if (!exists) await storage.createBucket(BUCKET, { location: 'US', storageClass: 'STANDARD', uniformBucketLevelAccess: true });
  try { await b.setMetadata({ lifecycle: LIFECYCLE }); } catch (e) { /* the old rule stays; said in the log by the caller */ }
  return b;
}

async function run(log) {
  const storage = new Storage();
  await ensureBucket(storage);
  const client = new v1.FirestoreAdminClient();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const prefix = `gs://${BUCKET}/${stamp}`;
  const [op] = await client.exportDocuments({ name: client.databasePath(PROJECT, '(default)'), outputUriPrefix: prefix, collectionIds: [] });
  if (log) log(`backup started → ${prefix} (${op.name})`);
  return { bucket: BUCKET, folder: stamp, operation: op.name };
}

/* Which dated files to keep: the newest `daily`, plus the first one of each month for `months` months. Pure, so it is tested.
   names: ['2026-12-20.json', …] or ['2026-12-20-ab12cd3.bundle', …]; returns the names to delete. */
function toPrune(names, daily, months) {
  const dated = names.map((n) => ({ n, d: (String(n).match(/(20\d\d-\d\d-\d\d)/) || [])[1] })).filter((x) => x.d).sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : (a.n < b.n ? 1 : -1)));
  const keep = new Set(dated.slice(0, daily || 30).map((x) => x.n));
  const firstOf = {}; dated.slice().reverse().forEach((x) => { const m = x.d.slice(0, 7); if (!firstOf[m]) firstOf[m] = x.n; });
  Object.keys(firstOf).sort().reverse().slice(0, months || 12).forEach((m) => keep.add(firstOf[m]));
  return dated.filter((x) => !keep.has(x.n)).map((x) => x.n);
}
async function prune(b, prefix, log) {
  try { const [files] = await b.getFiles({ prefix }); const gone = toPrune(files.map((f) => f.name), 30, 12); for (const n of gone) { try { await b.file(n).delete(); } catch (e) { /* next night */ } } if (gone.length && log) log(`pruned ${gone.length} under ${prefix}`); }
  catch (e) { if (log) log('prune failed under ' + prefix + ': ' + e.message); }
}

/* The sign-in accounts, as a list: who can sign in and how. Never a password or its hash. */
async function accounts(log, deps) {
  const auth = (deps && deps.auth) || require('firebase-admin/auth').getAuth();
  const out = []; let tok;
  do { const r = await auth.listUsers(1000, tok); (r.users || []).forEach((u) => out.push({ uid: u.uid, email: u.email || '', verified: !!u.emailVerified, disabled: !!u.disabled, name: u.displayName || '', providers: (u.providerData || []).map((p) => p.providerId), created: (u.metadata && u.metadata.creationTime) || '', lastSignIn: (u.metadata && u.metadata.lastSignInTime) || '' })); tok = r.pageToken; } while (tok);
  const day = new Date((deps && deps.now) || Date.now()).toISOString().slice(0, 10);
  const b = (deps && deps.bucket) || await ensureBucket(new Storage());
  await b.file(`accounts/${day}.json`).save(JSON.stringify({ at: new Date((deps && deps.now) || Date.now()).toISOString(), project: PROJECT, count: out.length, accounts: out }, null, 1), { contentType: 'application/json', resumable: false });
  await prune(b, 'accounts/', log); await prune(b, 'code/', log);
  if (log) log(`accounts list written: ${out.length}`);
  return { file: `accounts/${day}.json`, count: out.length };
}

/* The last exports in the bucket, newest first — what the owners see. The folders are listed by name, not by walking every file:
   until Dec 20, 2026 the list stopped at the first 2,000 files and so showed nights from weeks ago as the newest. */
async function nights(b, n) {
  const res = await b.getFiles({ delimiter: '/', autoPaginate: false, maxResults: 1000 });
  const prefixes = ((res[2] && res[2].prefixes) || []).map((p) => p.replace(/\/$/, '')).filter((p) => NIGHT.test(p)).sort().reverse().slice(0, n || 14);
  const runs = [];
  for (const folder of prefixes) { const [files] = await b.getFiles({ prefix: folder + '/' }); const r = { folder, files: files.length, bytes: 0, done: false }; for (const f of files) { r.bytes += Number((f.metadata && f.metadata.size) || 0); if (/\.overall_export_metadata$/.test(f.name)) r.done = true; } runs.push(r); }
  return runs;
}
async function status() {
  const storage = new Storage();
  const b = storage.bucket(BUCKET);
  const [exists] = await b.exists();
  if (!exists) return { bucket: BUCKET, exists: false, runs: [] };
  return { bucket: BUCKET, exists: true, keepDays: KEEP_DAYS, runs: await nights(b, 14) };
}

/* One line per part, for the Dashboard: when it last ran, how big, and whether it is older than it should be. */
const nightAt = (folder) => Date.parse(folder.slice(0, 10) + 'T' + folder.slice(11).replace(/-/g, ':') + 'Z') || 0;
function partsOf(x, now) {
  const late = (at, hours) => !at || now - at > hours * 3600000;
  const db0 = (x.runs || []).find((r) => r.done) || null; const dbAt = db0 ? nightAt(db0.folder) : 0;
  const parts = [
    { id: 'database', name: 'Database', every: 'every night', at: dbAt, bytes: db0 ? db0.bytes : 0, late: late(dbAt, 30) },
    { id: 'accounts', name: 'Sign-in accounts', every: 'every night', at: x.accountsAt || 0, bytes: x.accountsBytes || 0, late: late(x.accountsAt, 30) },
    { id: 'code', name: 'Code', every: 'on every publish', at: x.codeAt || 0, bytes: x.codeBytes || 0, late: !x.codeAt, note: x.codeName || '' },
    { id: 'stripe', name: 'Stripe (catalog nightly, customers monthly)', every: 'every night', at: x.stripeAt || 0, bytes: x.stripeBytes || 0, late: late(x.stripeAt, 30) },
    { id: 'drive', name: 'Copy in Google Drive', every: 'every night', at: x.driveAt || 0, bytes: 0, late: x.driveOn ? late(x.driveAt, 30) : true, note: x.driveOn ? (x.driveError || (x.driveFiles != null ? x.driveFiles + ' files copied last run' : '')) : 'not connected yet: an owner has to give the Drive folder' },
  ];
  return { parts, ok: parts.every((p) => !p.late), late: parts.filter((p) => p.late).map((p) => p.name) };
}
async function state(db, deps) {
  const now = (deps && deps.now) || Date.now(); const b = (deps && deps.bucket) || new Storage().bucket(BUCKET);
  const x = { runs: [] };
  try { x.runs = await nights(b, 3); } catch (e) { x.error = e.message; }
  const newest = async (prefix) => { try { const [files] = await b.getFiles({ prefix }); let best = null; for (const f of files) { const t = Date.parse((f.metadata && f.metadata.updated) || '') || 0; if (!best || t > best.t) best = { t, size: Number((f.metadata && f.metadata.size) || 0), name: f.name }; } return best; } catch (e) { return null; } };
  const a = await newest('accounts/'); if (a) { x.accountsAt = a.t; x.accountsBytes = a.size; }
  const sp = await newest('stripe/catalog-'); if (sp) { x.stripeAt = sp.t; x.stripeBytes = sp.size; }
  const c = await newest('code/'); if (c) { x.codeAt = c.t; x.codeBytes = c.size; x.codeName = c.name.replace(/^code\//, ''); }
  let st = {}, cfg = {}; try { st = (await db.doc('settings/backupState').get()).data() || {}; cfg = (await db.doc('settings/backup').get()).data() || {}; } catch (e) { /* shown as not connected */ }
  x.driveOn = !!cfg.driveFolder; x.driveAt = st.driveAt || 0; x.driveFiles = st.driveFiles; x.driveError = st.driveError || '';
  return Object.assign({ at: now, bucket: BUCKET, driveFolder: cfg.driveFolder || '' }, partsOf(x, now));
}

module.exports = { run, status, accounts, state, partsOf, toPrune, nightAt, BUCKET, PROJECT };
