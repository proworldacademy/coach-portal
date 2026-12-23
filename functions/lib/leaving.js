/* A FAMILY THAT WANTS TO PAUSE OR LEAVE (owners, Dec 22, 2026, 6:46 PM): Gonzalo calls the same day, and before his call the player's director
   gets a NOTE in the app, not a task. Two sources, each one shown once (leavingNotes/<id>):
     Olivia   `leaving` in GET /api/waiting: what a family wrote to us. Gonzalo's call activity is made on her side.
     the app  a family's own request to cancel or pause (familyRequests). Gonzalo is told here too, since Pipedrive does not know of it.
   Only the last three days are looked at, so nothing old is sent. Nothing here writes to a family or changes a plan. */
'use strict';
const crypto = require('crypto'); const T = require('./tryouts'); const CAL = require('./calendar');
const SITE = 'https://proworld-coach-portal.web.app'; const DAYS3 = 3 * 864e5; const LIVE_FROM = Date.parse('2026-12-22T05:00:00Z');
const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const key = (src, id) => src + '_' + crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 20);
async function allDirectors(db) { return (await db.collection('staff').where('active', '==', true).get()).docs.filter((d) => String((d.data() || {}).role || '').toLowerCase() === 'director').map((d) => d.id.toLowerCase()); }
async function sweep(db, deps) {
  const now = (deps && deps.now) || Date.now(); const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: CAL.TZ, hourCycle: 'h23', hour: '2-digit' }).format(new Date(now))); const out = { notes: 0 }; if (h < 7 || h >= 20) return out;
  const rows = []; const fresh = (at) => at >= LIVE_FROM && now - at < DAYS3;
  try { const w = await require('./waiting').read(db, { now }); for (const x of w.leaving || []) if (x.id && fresh(x.at)) rows.push({ k: key('olivia', x.id), parent: x.parent, player: x.player, said: x.said, from: 'olivia' }); } catch (e) { out.why = String(e.message || '').slice(0, 120); }
  for (const kind of ['cancel', 'pause']) for (const d of (await db.collection('familyRequests').where('kind', '==', kind).get()).docs) { const x = d.data() || {}; if ((x.state || 'open') === 'open' && fresh(Number(x.at) || 0)) rows.push({ k: key('app', d.id), pid: x.player || '', parent: x.name || '', player: x.playerName || '', said: x.text || '', from: 'app', kind }); }
  if (!rows.length) return out; let players = null;
  for (const r of rows) {
    const ref = db.doc('leavingNotes/' + r.k); if ((await ref.get()).exists) continue; await ref.set({ at: now, from: r.from, player: r.player });        // marked first: never twice
    if (!players) players = (await db.collection('players').get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})).filter((p) => p.status !== 'finished');
    let p = r.pid ? players.find((x) => x.id === r.pid) : null; if (!p && r.player) { const same = players.filter((x) => require('./health').sameChild(x.name, r.player)); p = same.length === 1 ? same[0] : null; }
    let to = p ? await T.directorsFor(db, p.group) : []; if (!to.length) to = await allDirectors(db);
    const who = (p && p.name) || r.player || 'a player whose name we do not have'; const text = `For your information: the family of ${who}${r.parent ? ' (' + r.parent + ')' : ''} ${r.kind === 'pause' ? 'asked to pause' : r.kind === 'cancel' ? 'asked to leave' : 'wants to pause or leave'}. Gonzalo calls them today.${r.said ? ' They said: "' + clip(r.said, 220) + '"' : ''}${p && p.coach ? ' Coach: ' + p.coach + '.' : ''} Nothing for you to do, unless you know something he should hear before the call.${p ? '\n' + SITE + '/portal#/p/' + encodeURIComponent(p.id) : ''}`;
    out.notes += await T.tellAll(deps, to, text);
    if (r.from === 'app') await T.tellAll(deps, [await T.gonzalo(db)], `Call today: the family of ${who}${r.parent ? ' (' + r.parent + ')' : ''} asked to ${r.kind === 'pause' ? 'pause' : 'leave'} in the app.${r.said ? ' "' + clip(r.said, 220) + '"' : ''}\n${SITE}/backend#desk`);
  }
  return out;
}
module.exports = { sweep };
