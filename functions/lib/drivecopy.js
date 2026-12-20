/* THE COPY IN GOOGLE DRIVE (owner, Dec 20, 2026; spec: the project page claude/backup-plan.md).
   Every night, after the database export, what is in the backups bucket is copied into one Google Drive folder that the owners hold:
     Database/<night>/…           the whole database export of that night (restore: gcloud firestore import)
     Sign-in accounts/<day>.json  who can sign in
     Code/<repo>/<file>.bundle    the code with its whole history (restore: git clone <file>.bundle)
     Videos/<player>/<file>       the coaches' stroke videos
     READ ME FIRST - how to rebuild (<date>).txt   the restore guide (lib/restoreguide.js)
   The engine signs in to Drive as its own service account: no key is stored anywhere. For that an owner does two things once, on
   Google's own pages: adds the service account to the Drive folder (a shared drive, as Content manager), and gives the folder's link
   here (POST /admin/backup/drive, owners only; the id is kept in settings/backup.driveFolder). Until then this does nothing.
   A file already in Drive under the same name is not copied again. Nothing is ever deleted in Drive from here. */
'use strict';
const API = 'https://www.googleapis.com/drive/v3';
const UP = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true';
const FOLDER = 'application/vnd.google-apps.folder';
const VIDEO_BUCKET = 'proworld-coach-portal.firebasestorage.app';
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/* a Drive folder link or a bare id → the id */
function folderId(v) { const t = String(v || '').trim(); const m = t.match(/\/folders\/([A-Za-z0-9_-]{10,})/) || t.match(/[?&]id=([A-Za-z0-9_-]{10,})/) || t.match(/^([A-Za-z0-9_-]{10,})$/); return m ? m[1] : ''; }

/* where a bucket object goes in Drive: [folder names…, file name]; null = not copied */
function placeOf(name) {
  const p = String(name).split('/');
  if (/^20\d\d-\d\d-\d\dT/.test(p[0])) return ['Database'].concat(p);
  if (p[0] === 'accounts' && p.length === 2) return ['Sign-in accounts', p[1]];
  if (p[0] === 'code' && p.length === 3) return ['Code', p[1], p[2]];
  if (p[0] === 'stripe' && p.length === 2) return ['Stripe', p[1]];
  return null;
}

async function tokenOf() { const { GoogleAuth } = require('google-auth-library'); const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/drive'] }); const c = await auth.getClient(); const t = await c.getAccessToken(); return { token: (t && t.token) || t, email: c.email || (await auth.getCredentials().catch(() => ({}))).client_email || '' }; }

/* the Drive calls, over plain HTTPS; replaced by a fake in the tests */
function driveOf(token, fetchFn) {
  const f = fetchFn || fetch; const h = { authorization: 'Bearer ' + token };
  const j = async (r) => { const t = await r.text(); let o = null; try { o = JSON.parse(t); } catch (e) { o = null; } if (!r.ok) { const e = new Error((o && o.error && o.error.message) || ('Drive said ' + r.status)); e.status = r.status; throw e; } return o || {}; };
  return {
    async list(parent) { const out = []; let page = ''; do { const o = await j(await f(`${API}/files?q=${encodeURIComponent(`'${esc(parent)}' in parents and trashed = false`)}&fields=nextPageToken,files(id,name,mimeType)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${page ? '&pageToken=' + encodeURIComponent(page) : ''}`, { headers: h })); (o.files || []).forEach((x) => out.push(x)); page = o.nextPageToken || ''; } while (page); return out; },
    async mkdir(parent, name) { return j(await f(`${API}/files?supportsAllDrives=true&fields=id,name`, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, h), body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }) })); },
    async put(parent, name, bytes, type) {
      const r = await f(UP, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': type || 'application/octet-stream', 'x-upload-content-length': String(bytes.length) }, h), body: JSON.stringify({ name, parents: [parent] }) });
      if (!r.ok) return j(r); const loc = r.headers.get('location'); if (!loc) throw new Error('Drive gave no upload address.');
      return j(await f(loc, { method: 'PUT', headers: { 'content-length': String(bytes.length), 'content-type': type || 'application/octet-stream' }, body: bytes }));
    },
    async about(id) { return j(await f(`${API}/files/${encodeURIComponent(id)}?fields=id,name,mimeType,driveId&supportsAllDrives=true`, { headers: h })); },
  };
}

/* Copy what is new. `objects`: [{ name, size, read: async () => Buffer }] from the bucket. Returns { copied, skipped, bytes }. */
async function copyAll(drive, root, objects, opts) {
  const maxMs = (opts && opts.maxMs) || 420000; const t0 = Date.now(); const kids = {}; const dirs = { '': root };
  const kidsOf = async (id) => { if (!kids[id]) { kids[id] = {}; (await drive.list(id)).forEach((x) => { kids[id][x.name] = x; }); } return kids[id]; };
  const dirOf = async (path) => { let id = root, key = ''; for (const name of path) { key += '/' + name; if (!dirs[key]) { const k = await kidsOf(id); if (k[name] && k[name].mimeType === FOLDER) dirs[key] = k[name].id; else { const made = await drive.mkdir(id, name); dirs[key] = made.id; k[name] = { id: made.id, name, mimeType: FOLDER }; kids[made.id] = {}; } } id = dirs[key]; } return id; };
  const out = { copied: 0, skipped: 0, bytes: 0, left: 0 };
  /* first, one after the other: where each file goes and whether it is already there (folders are made once). Then the uploads,
     four at a time: one at a time took about 2.7 seconds a file, too slow for a night of a few hundred files (Dec 20, 2026). */
  const todo = [];
  for (const o of objects) {
    const place = o.place || placeOf(o.name); if (!place) continue;
    if (Date.now() - t0 > maxMs) { out.left++; continue; }   // the rest goes with the next run
    const dir = await dirOf(place.slice(0, -1)); const fname = place[place.length - 1]; const k = await kidsOf(dir);
    if (k[fname]) { out.skipped++; continue; }
    k[fname] = { name: fname, pending: true }; todo.push({ o, dir, fname, k });
  }
  let next = 0; const errors = [];
  const worker = async () => { for (;;) { const i = next++; if (i >= todo.length) return; const x = todo[i];
    if (Date.now() - t0 > maxMs) { out.left++; delete x.k[x.fname]; continue; }
    try { const bytes = await x.o.read(); const made = await drive.put(x.dir, x.fname, bytes, /\.json$/.test(x.fname) ? 'application/json' : /\.txt$/.test(x.fname) ? 'text/plain' : 'application/octet-stream'); x.k[x.fname] = { id: made.id, name: x.fname }; out.copied++; out.bytes += bytes.length; }
    catch (e) { delete x.k[x.fname]; errors.push(e); out.left++; } } };
  await Promise.all(Array.from({ length: Math.min((opts && opts.lanes) || 4, Math.max(1, todo.length)) }, worker));
  if (errors.length && !out.copied) throw errors[0];   // nothing went through: say why. Some went through: the rest goes next run.
  return out;
}

/* The nightly run. Looks at the last `nights` database folders that finished, every accounts list and every code copy. */
async function run(db, deps) {
  const cfg = (await db.doc('settings/backup').get()).data() || {}; const root = folderId(cfg.driveFolder);
  if (!root) return { on: false };
  const now = (deps && deps.now) || Date.now(); const B = require('./backup');
  try {
    const b = (deps && deps.bucket) || new (require('@google-cloud/storage').Storage)().bucket(B.BUCKET);
    const drive = (deps && deps.drive) || driveOf((await tokenOf()).token);
    const [files] = await b.getFiles(); const done = new Set(files.filter((f) => /\.overall_export_metadata$/.test(f.name)).map((f) => f.name.split('/')[0]));
    const lastNights = Array.from(done).sort().reverse().slice(0, (deps && deps.nights) || 3);
    const pick = files.filter((f) => { const top = f.name.split('/')[0]; return top === 'accounts' || top === 'code' || top === 'stripe' || lastNights.includes(top); })
      .sort((a, c) => (a.name < c.name ? 1 : -1))   // newest names first: tonight's before last week's
      .map((f) => ({ name: f.name, size: Number((f.metadata && f.metadata.size) || 0), read: async () => (await f.download())[0] }));
    /* the restore guide, as a plain file at the top of the folder (a new file when its date changes) */
    const G = require('./restoreguide'); pick.unshift({ name: G.NAME, place: [G.NAME], size: G.TEXT.length, read: async () => Buffer.from(G.TEXT, 'utf8') });
    pick.unshift({ name: G.SETTINGS_NAME, place: [G.SETTINGS_NAME], size: G.SETTINGS.length, read: async () => Buffer.from(G.SETTINGS, 'utf8') });
    /* the coaches' stroke videos (file storage, clips/<player>/<file>): Videos/<player>/<file>. A file over 400 MB is left for a hand copy. */
    try { const vb = (deps && deps.videoBucket) || new (require('@google-cloud/storage').Storage)().bucket(VIDEO_BUCKET); const [vf] = await vb.getFiles({ prefix: 'clips/' });
      vf.forEach((f) => { const p = f.name.split('/'); const size = Number((f.metadata && f.metadata.size) || 0); if (p.length === 3 && p[2] && p[1] !== '_selftest' && size <= 400 * 1048576) pick.push({ name: f.name, place: ['Videos', p[1], p[2]], size, read: async () => (await f.download())[0] }); }); }
    catch (e) { /* no videos yet, or the bucket cannot be read: the rest still goes */ }
    const out = await copyAll(drive, root, pick, deps);
    await db.doc('settings/backupState').set({ driveAt: now, driveFiles: out.copied, driveSkipped: out.skipped, driveBytes: out.bytes, driveLeft: out.left, driveError: '' }, { merge: true });
    return Object.assign({ on: true }, out);
  } catch (e) {
    const msg = e && e.status === 404 ? 'The Drive folder was not found: the engine\'s account has not been added to it.' : e && e.status === 403 ? 'Drive refused: the engine\'s account may not write in that folder, or the Drive API is not switched on.' : String((e && e.message) || e).slice(0, 300);
    try { await db.doc('settings/backupState').set({ driveTriedAt: now, driveError: msg }, { merge: true }); } catch (x) { /* logged by the caller */ }
    const err = new Error(msg); err.drive = true; throw err;
  }
}

/* an owner gives the folder (its link); the engine checks it can see it and says under which account it signs in */
async function connect(db, who, body, deps) {
  if (!who || !who.owner) { const e = new Error('Owners only.'); e.status = 403; e.code = 'owner'; throw e; }
  const id = folderId(body && body.folder);
  if (!id) { await db.doc('settings/backup').set({ driveFolder: '', by: who.email || '', at: Date.now() }, { merge: true }); return { on: false }; }
  let email = ''; let seen = null, problem = '';
  try { const t = (deps && deps.token) || await tokenOf(); email = t.email || ''; const drive = (deps && deps.drive) || driveOf(t.token); seen = await drive.about(id); if (seen.mimeType !== FOLDER) problem = 'That link is a file, not a folder.'; }
  catch (e) { problem = e.status === 404 ? 'The engine cannot see that folder yet. Add its account to the folder first.' : e.status === 403 ? 'Drive refused. The Drive API may not be switched on for the project.' : String(e.message || e).slice(0, 200); }
  if (problem) return { on: false, problem, account: email };
  await db.doc('settings/backup').set({ driveFolder: id, driveName: seen.name || '', by: who.email || '', at: Date.now() }, { merge: true });
  return { on: true, folder: id, name: seen.name || '', account: email };
}

module.exports = { run, connect, copyAll, placeOf, folderId, driveOf, tokenOf };
