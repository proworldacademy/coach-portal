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

/* sign(path) -> a link that expires. Left out, the engine's own storage signs it. */
async function signer(path) {
  const { Storage } = require('@google-cloud/storage');
  const [url] = await new Storage().bucket(BUCKET).file(path).getSignedUrl({ version: 'v4', action: 'read', expires: Date.now() + HOURS * 3600 * 1000 });
  return url;
}

async function forPlayer(db, pid, opts) {
  const o = opts || {}; const sign = o.sign || signer; const max = o.max || 12;
  const snap = await db.collection('videos').where('playerId', '==', pid).get();
  const rows = snap.docs.map((d) => Object.assign({ id: d.id }, d.data() || {})).filter((v) => mine(v, pid)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, max);
  const out = [];
  for (const v of rows) {
    let url = ''; try { url = String(await sign(v.path) || ''); } catch (e) { url = ''; if (o.log) o.log(e); }
    out.push({ id: v.id, at: v.sharedAt || v.createdAt || 0, stroke: line(v.category, 40), title: line(v.title, 80), note: line(v.note, 200), seconds: Math.round(Number(v.seconds) || 0), coach: line(v.byName, 60).split(' ')[0] || '', url: /^https:\/\//.test(url) ? url : '' });
  }
  return out;
}

module.exports = { forPlayer, mine, BUCKET };
