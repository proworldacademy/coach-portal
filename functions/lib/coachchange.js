'use strict';
/* R-027 (Plan, Section 1): a coach change keeps its history — from, to, date, reason, who — and the family is told.
   "Level and coach moves happen by text today."
   - log: the portal calls it right after a director moves a player (Coach Board drag or menu, the player's edit form). The engine
     writes the line with the signed-in person and the time; "to" is read from the player's record, not taken from the page.
   - reason: a director adds or corrects the reason on a line.
   - recent: the last changes, for the Coach Board.
   - sweep: ten minutes after a change that still stands, the family is told once (so a wrong drop that is undone tells nobody).
     Telling families is OFF until an owner switches it on (settings/coachChange.notify): it writes to real parents.
   No money, no contact details in the history. */
const S = require('./stripe');
const CC = require('./coachcal');

const WAIT = 10 * 60 * 1000;
const canMove = (who) => !!(who && (who.owner || who.admin || who.director));
const clean = (v, n) => S.clean(v, n || 80);

async function lastFor(db, pid) {
  let rows = []; try { rows = (await db.collection('coachChanges').where('player', '==', pid).get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})); } catch (e) { rows = []; }
  return rows.sort((a, b) => (b.at || 0) - (a.at || 0))[0] || null;
}

async function log(db, who, body, opts) {
  if (!canMove(who)) throw S.err(403, 'director', 'Directors and owners move players.');
  const pid = clean(body && body.player, 60); if (!pid) throw S.err(400, 'player', 'Which player?');
  const snap = await db.doc('players/' + pid).get(); if (!snap.exists) throw S.err(404, 'player', 'That player is not on the roster.');
  const p = snap.data() || {}; const to = String(p.coach || '').trim();
  const last = await lastFor(db, pid); const from = last ? String(last.to || '') : clean(body && body.from, 60);
  if (CC.fold(from) === CC.fold(to)) return { ok: true, same: true };
  const at = (opts && opts.now) || Date.now(); const id = pid + '_' + at;
  await db.doc('coachChanges/' + id).set({ player: pid, name: p.name || '', from, to, reason: clean(body && body.reason, 200), by: who.email || '', byName: who.name || who.email || '', at, told: '' });
  return { ok: true, id, from, to };
}

async function reason(db, who, body) {
  if (!canMove(who)) throw S.err(403, 'director', 'Directors and owners only.');
  const id = clean(body && body.id, 120); const ref = db.doc('coachChanges/' + id); const snap = await ref.get(); if (!id || !snap.exists) throw S.err(404, 'change', 'That change is not on file.');
  await ref.set({ reason: clean(body && body.reason, 200), reasonBy: who.email || '' }, { merge: true });
  return { ok: true, id };
}

async function recent(db, who, body) {
  if (!canMove(who)) throw S.err(403, 'director', 'Directors and owners only.');
  const pid = clean(body && body.player, 60);
  let rows = []; try { const q = pid ? db.collection('coachChanges').where('player', '==', pid) : db.collection('coachChanges'); rows = (await q.get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})); } catch (e) { rows = []; }
  rows.sort((a, b) => (b.at || 0) - (a.at || 0));
  return { changes: rows.slice(0, pid ? 50 : 30).map((r) => ({ id: r.id, player: r.player, name: r.name || '', from: r.from || '', to: r.to || '', reason: r.reason || '', by: r.byName || '', at: r.at || 0, told: r.told || '' })), notify: await notifyOn(db) };
}

async function notifyOn(db) { try { const s = await db.doc('settings/coachChange').get(); return s.exists && (s.data() || {}).notify === true; } catch (e) { return false; } }
async function setNotify(db, who, body) {
  if (!who || who.owner !== true) throw S.err(403, 'owner', 'Owners only.');
  const on = !!(body && body.on === true);
  await db.doc('settings/coachChange').set({ notify: on, by: who.email || '', at: Date.now() }, { merge: true });
  return { ok: true, on };
}

/* Ten minutes after a change that still stands: the family is told, once. deps.tellFamily(email, { subject, text, push }). */
async function sweep(db, now, deps) {
  const out = { told: 0, skipped: 0, on: await notifyOn(db) };
  let rows = []; try { rows = (await db.collection('coachChanges').where('told', '==', '').get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})); } catch (e) { rows = []; }
  const t = now || Date.now(); const dueRows = rows.filter((r) => t - (r.at || 0) >= WAIT).sort((a, b) => (a.at || 0) - (b.at || 0));
  for (const r of dueRows) {
    const ref = db.doc('coachChanges/' + r.id); const last = await lastFor(db, r.player);
    let p = {}; try { const s = await db.doc('players/' + r.player).get(); p = s.exists ? (s.data() || {}) : {}; } catch (e) { p = {}; }
    const stands = last && last.id === r.id && CC.fold(String(p.coach || '')) === CC.fold(r.to) && String(r.to || '').trim();
    if (!out.on) { await ref.set({ told: 'off' }, { merge: true }); out.skipped++; continue; }
    if (!stands) { await ref.set({ told: 'superseded' }, { merge: true }); out.skipped++; continue; }
    let email = ''; try { const c = await db.doc(`players/${r.player}/private/contact`).get(); email = String((c.exists && (c.data() || {}).email) || '').trim().toLowerCase(); } catch (e) { email = ''; }
    if (!email) { await ref.set({ told: 'no_email' }, { merge: true }); out.skipped++; continue; }
    await ref.set({ told: 'sending', toldAt: t }, { merge: true });   // written first: never told twice
    const first = String(p.name || r.name || 'your player').split(' ')[0];
    const line = r.from ? `${first} now trains with Coach ${r.to} (before: Coach ${r.from}).` : `${first}'s coach is Coach ${r.to}.`;
    try { if (deps && deps.tellFamily) await deps.tellFamily(email, { subject: `${first}'s coach at ProWorld`, text: ['Hello,', '', line, '', 'You can message the coach from the app. Any question, ask the front desk in the app.', '', 'ProWorld Academy'].join('\n'), push: { title: 'Coach update', body: line, url: '/family', tag: 'coach-change' } });
      await ref.set({ told: 'yes' }, { merge: true }); out.told++; }
    catch (e) { await ref.set({ told: 'failed' }, { merge: true }); out.skipped++; }
  }
  return out;
}

module.exports = { log, reason, recent, sweep, notifyOn, setNotify, WAIT };
