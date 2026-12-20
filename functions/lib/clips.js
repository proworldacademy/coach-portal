/* R-048, the family side of an uploaded clip (Dec 20, 2026). A coach uploads a short video of a stroke from the phone (PR 357): it is
   a line in `videos` with the storage path clips/<playerId>/<file>, and it is for the coaches only until the coach taps "Share with
   the family" (the owner's rule, Dec 19: "the coach approves and confirms that the parents can see it").
   A family's sign-in reads nothing in the storage itself (storage.rules). The engine hands the parent of that player a link that
   works for two hours, for the clips that are shared, and nothing else: a clip that is not shared, or whose path is not under that
   player's own folder, is never listed. "Stop sharing" takes it off the page at the next load; a link already handed out runs out by itself. */
'use strict';

const BUCKET = 'proworld-coach-portal.firebasestorage.app';
const HOURS = 2;
const line = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

function mine(v, pid) {
  if (!v || v.clip !== true || v.shared !== true || String(v.playerId || '') !== String(pid)) return false;
  const p = String(v.path || ''); const head = 'clips/' + pid + '/';
  return p.startsWith(head) && !p.includes('..') && /^[A-Za-z0-9._-]+$/.test(p.slice(head.length));
}

/* THE LINK (changed Dec 20, 2026, after the live test: the engine's account is not allowed to sign storage links, so every clip
   said "could not be opened"). The clip now plays THROUGH the engine: GET /api/clip/<video id>?e=<expires>&s=<signature>.
   The signature is made with a key only the engine holds (engineKeys/clips, no browser can read it), it runs out after two hours,
   and at every request the engine looks at the clip again: "Stop sharing" closes a link at once. */
const crypto = require('crypto');
let KEY = null;
async function keyOf(db) {
  if (KEY) return KEY;
  const ref = db.collection('engineKeys').doc('clips'); let snap = await ref.get();
  if (!snap.exists || !(snap.data() || {}).k) { try { await ref.create({ k: crypto.randomBytes(32).toString('hex'), at: Date.now() }); } catch (e) { /* another instance made it first */ } snap = await ref.get(); }
  KEY = String((snap.data() || {}).k || ''); if (KEY.length < 32) { KEY = null; throw new Error('no clip key'); }
  return KEY;
}
const sigOf = (key, id, exp) => crypto.createHmac('sha256', key).update(id + '.' + exp).digest('base64url');
const linkOf = (key, id, now) => { const exp = (now || Date.now()) + HOURS * 3600 * 1000; return `/api/clip/${id}?e=${exp}&s=${sigOf(key, id, exp)}`; };
function okLink(key, id, e, s, now) {
  const exp = Number(e); if (!/^[A-Za-z0-9]{6,40}$/.test(String(id)) || !Number.isFinite(exp) || exp < (now || Date.now()) || exp > (now || Date.now()) + (HOURS + 1) * 3600 * 1000) return false;
  const want = Buffer.from(sigOf(key, id, exp)); const got = Buffer.from(String(s || ''));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

async function forPlayer(db, pid, opts) {
  const o = opts || {}; const max = o.max || 12;
  const snap = await db.collection('videos').where('playerId', '==', pid).get();
  const rows = snap.docs.map((d) => Object.assign({ id: d.id }, d.data() || {})).filter((v) => mine(v, pid) && /^[A-Za-z0-9]{6,40}$/.test(v.id)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, max);
  let key = ''; if (rows.length) { try { key = o.key || await keyOf(db); } catch (e) { key = ''; if (o.log) o.log(e); } }
  return rows.map((v) => ({ id: v.id, at: v.sharedAt || v.createdAt || 0, stroke: line(v.category, 40), title: line(v.title, 80), note: line(v.note, 200), seconds: Math.round(Number(v.seconds) || 0), coach: line(v.byName, 60).split(' ')[0] || '', url: key ? linkOf(key, v.id, o.now) : '' }));
}

/* which bytes to send: the whole file with no Range, else the asked part, at most CHUNK at a time (the player asks for the next one) */
const CHUNK = 6 * 1024 * 1024;
function rangeOf(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim()); if (!m || (m[1] === '' && m[2] === '')) return null;
  let start; let end;
  if (m[1] === '') { const n = Number(m[2]); if (!n) return { bad: true }; start = Math.max(0, size - n); end = size - 1; } else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || end < start) return { bad: true };
  return { start, end: Math.min(end, start + CHUNK - 1) };
}

/* GET /api/clip/<id>: no sign-in (a <video> cannot send one); the signed, short-lived link is the pass */
async function serve(db, req, res, id, opts) {
  const o = opts || {}; const deny = (st) => res.status(st).set('Cache-Control', 'no-store').type('text').send(st === 416 ? 'Range not satisfiable' : 'This video link is not valid any more. Open the app again.');
  let key = ''; try { key = o.key || await keyOf(db); } catch (e) { return deny(404); }
  if (!okLink(key, id, req.query && req.query.e, req.query && req.query.s, o.now)) return deny(404);
  const snap = await db.collection('videos').doc(id).get(); const v = snap.exists ? snap.data() : null;
  if (!v || !mine(v, v.playerId)) return deny(404);
  const file = o.file ? o.file(v.path) : new (require('@google-cloud/storage').Storage)().bucket(BUCKET).file(v.path);
  let meta; try { [meta] = await file.getMetadata(); } catch (e) { if (o.log) o.log(e); return deny(404); }
  const size = Number(meta.size) || 0; if (!size) return deny(404);
  const type = /^video\/[a-z0-9.+-]+$/i.test(String(meta.contentType || '')) ? meta.contentType : 'video/mp4';
  const r = rangeOf(req.headers && req.headers.range, size); if (r && r.bad) { res.set('Content-Range', `bytes */${size}`); return deny(416); }
  res.set('Content-Type', type).set('Accept-Ranges', 'bytes').set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff').set('Content-Disposition', 'inline');
  if (r) { res.status(206).set('Content-Range', `bytes ${r.start}-${r.end}/${size}`).set('Content-Length', String(r.end - r.start + 1)); } else { res.status(200).set('Content-Length', String(size)); }
  if (req.method === 'HEAD') return res.end();
  return new Promise((done) => { const st = file.createReadStream(r ? { start: r.start, end: r.end } : {}); st.on('error', (e) => { if (o.log) o.log(e); try { res.destroy(); } catch (x) { /* gone */ } done(); }); st.on('end', done); st.pipe(res); });
}

module.exports = { forPlayer, serve, mine, linkOf, okLink, rangeOf, BUCKET };
