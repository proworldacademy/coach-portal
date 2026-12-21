/* A LATE MAKE-UP REQUEST: the director approves, Admin is the backup (owners, Antonio and Lorenzo, call of Dec 20, 2026).

   A family books a make-up by itself until 6 PM the day before. After 6 PM it is a REQUEST in the app. The director of the program
   approves it; Admin does when the program has no director, or when nobody has answered by the morning. The director gets the request
   at once (gap B of Changelog row 430).

   THE CONTRACT WITH THE FAMILY SIDE (APP - Parents and Payments owns the family page and lib/family.js):
     the family side writes the request as it writes every family request, in `familyRequests`, with
       kind: 'makeup', player, playerName, email, text, state: 'open'      (today's shape, nothing new needed)
       date: 'YYYY-MM-DD'   the day asked for                                  (new, optional but wanted)
       late: true            asked after the 6 PM line                          (new, optional)
     and this file does the rest: `route` finds the director and tells him (the router calls it right after the request is saved),
     `decide` is the director's or Admin's yes or no, `overnight` hands what nobody answered to Admin in the morning.
     On a yes the request reads status 'approved', approvedBy, approvedByRole ('director' | 'admin'), state 'open': booking the day on
     the child's schedule is the family side's step (it owns familyDays); until that is wired, Admin books it and marks the request done.
   Nothing is charged here. */
const S = require('./stripe');
const CAL = require('./calendar');
const CC = require('./coachcal');

const low = (e) => String(e || '').trim().toLowerCase();
/* the directors of the child's program: the directors of the child's group, then the directors of the child's coach */
async function directorsFor(db, pid) {
  let p = null; try { const d = await db.doc('players/' + pid).get(); p = d.exists ? (d.data() || {}) : null; } catch (e) { p = null; }
  if (!p) return [];
  const out = new Set();
  try { if (p.group) { const g = await db.doc('groups/' + p.group).get(); const gd = g.exists ? (g.data() || {}) : {}; (Array.isArray(gd.directors) ? gd.directors : []).forEach((e) => out.add(low(e))); } } catch (e) { /* none set */ }
  if (!out.size && p.coach) (await CC.directorsOf(db, p.coach)).forEach((e) => out.add(low(e)));
  return Array.from(out).filter(Boolean);
}
const sayDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';
const line = (r) => `${r.playerName || 'A player'}${r.date ? ', for ' + sayDay(r.date) : ''}${r.text ? `: "${S.clean(r.text, 200)}"` : ''} (from ${r.name || r.email || 'the family'})`;

/* right after the request is saved: the director hears at once; no director, Admin does */
async function route(db, id, deps) {
  const ref = db.doc('familyRequests/' + id); const d = await ref.get(); if (!d.exists) return { ok: false };
  const r = d.data() || {}; if (r.kind !== 'makeup' || (r.state || 'open') !== 'open' || r.routedAt) return { ok: true, skipped: true };
  const dirs = r.player ? await directorsFor(db, r.player) : []; const now = (deps && deps.now) || Date.now();
  await ref.set({ directors: dirs, routedAt: now, routedTo: dirs.length ? 'director' : 'admin' }, { merge: true });
  const text = `Make-up request: ${line(r)}. ${dirs.length ? 'Yours to approve: open Players in the coach portal.' : 'This program has no director: Admin approves it under Family requests.'}`;
  if (dirs.length) { for (const e of dirs) { try { if (deps && deps.tell) await deps.tell(e, text); } catch (x) { /* the request is on the list either way */ } } }
  else { try { if (deps && deps.tellDesk) await deps.tellDesk(text); } catch (x) { /* on the list */ } }
  return { ok: true, to: dirs.length ? 'director' : 'admin', directors: dirs.length };
}

const isAdmin = (who) => !!(who && (who.owner || who.admin || who.role === 'desk' || who.billing));
const mayDecide = (who, r) => isAdmin(who) || (!!(who && who.director) && (r.directors || []).includes(low(who.email)));

/* the open make-up requests this login may answer */
async function list(db, who) {
  if (!isAdmin(who) && !(who && who.director)) return { requests: [] };
  let docs = []; try { docs = (await db.collection('familyRequests').where('kind', '==', 'makeup').get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})); } catch (e) { docs = []; }
  const rows = docs.filter((r) => (r.state || 'open') === 'open' && r.status !== 'approved' && r.status !== 'declined' && mayDecide(who, r)).sort((a, b) => (a.at || 0) - (b.at || 0));
  return { requests: rows.map((r) => ({ id: r.id, player: r.player || '', playerName: r.playerName || '', date: r.date || '', day: sayDay(r.date), text: r.text || '', from: r.name || '', at: r.at || 0, to: r.routedTo || '', handed: r.handedAt ? true : false })) };
}

/* yes or no, by the director or by Admin */
async function decide(db, who, body, deps) {
  const ref = db.doc('familyRequests/' + S.clean(body && body.id, 80)); const d = await ref.get(); if (!d.exists) throw S.err(404, 'request', 'That request is not on file.');
  const r = d.data() || {}; if (r.kind !== 'makeup') throw S.err(400, 'kind', 'That is not a make-up request.');
  if ((r.state || 'open') !== 'open' || r.status === 'approved' || r.status === 'declined') throw S.err(409, 'done', `That request is already answered${r.approvedByName ? ' by ' + r.approvedByName : ''}.`);
  if (!mayDecide(who, r)) throw S.err(403, 'director', 'The director of the program or Admin answers this request.');
  const ok = body.ok === true; const now = (deps && deps.now) || Date.now(); const role = isAdmin(who) ? 'admin' : 'director'; const short = String(r.playerName || '').split(' ')[0] || 'your player';
  if (ok) await ref.set({ status: 'approved', approvedAt: now, approvedBy: low(who.email), approvedByName: who.name || who.email, approvedByRole: role }, { merge: true });
  else await ref.set({ status: 'declined', state: 'done', approvedAt: now, approvedBy: low(who.email), approvedByName: who.name || who.email, approvedByRole: role, reply: S.clean(body.why, 300) || 'Not possible this time.', repliedAt: now, repliedBy: low(who.email) }, { merge: true });
  const said = ok ? `The make-up session for ${short}${r.date ? ' on ' + sayDay(r.date) : ''} is approved. You will see it on the schedule.` : `The make-up session for ${short}${r.date ? ' on ' + sayDay(r.date) : ''} is not possible this time.${body.why ? ' ' + S.clean(body.why, 300) : ''} Write to the front desk in the app for another day.`;
  try { if (r.email && deps && deps.tellFamily) await deps.tellFamily(r.email, { subject: ok ? 'ProWorld: make-up approved' : 'ProWorld: about your make-up request', text: `${said}\n\nProWorld Academy`, push: { title: ok ? 'Make-up approved' : 'Make-up request', body: said, url: '/family#requests', tag: 'request-' + d.id } }); } catch (e) { /* the answer is saved */ }
  /* Admin books an approved day until the family side books it by itself */
  try { if (ok && deps && deps.tellDesk) await deps.tellDesk(`Make-up approved by ${who.name || who.email}: ${line(r)}. Please put it on the schedule and mark the request done.`); } catch (e) { /* nicety */ }
  return { ok: true, approved: ok, by: role };
}

/* the morning: what no director answered overnight goes to Admin, once */
async function overnight(db, deps) {
  const now = (deps && deps.now) || Date.now(); const out = { handed: 0 };
  let docs = []; try { docs = (await db.collection('familyRequests').where('kind', '==', 'makeup').get()).docs; } catch (e) { docs = []; }
  for (const d of docs) { const r = d.data() || {};
    if ((r.state || 'open') !== 'open' || r.status === 'approved' || r.status === 'declined' || r.handedAt) continue;
    if (!r.routedAt) { await route(db, d.id, deps); continue; }                                     // one the router never saw: route it now
    if (r.routedTo !== 'director' || now - r.routedAt < 6 * 3600 * 1000) continue;                    // asked this morning: the director still has the day
    await d.ref.set({ handedAt: now, routedTo: 'admin' }, { merge: true }); out.handed++;
    try { if (deps && deps.tellDesk) await deps.tellDesk(`Make-up request not answered by the director overnight: ${line(r)}. Admin answers it now, under Family requests.`); } catch (e) { /* on the list */ }
  }
  return out;
}

module.exports = { route, list, decide, overnight, directorsFor, mayDecide };
