'use strict';
/* R-040 (Plan, Section 2; Lorenzo, Dec 16, 2026: "weekly message to each family"): the weekly note from the assigned coach.
   Three short lines per player, once a week: what we worked on, a win, what is next.

     weekNotes/<Monday>_<playerId> { player, name, week, worked, win, next, coach, by, byName, at, editedAt? }   engine only

   · who writes: the assigned coach (players/<id>.coach), a second coach of the player, a director for the coaches of their group,
     an owner or an administrator. One note per player per week; saving again in the same week replaces it.
   · who reads: the coach's own list (mine), Admin (overview: who has written, who has not), and the family side through
     `forPlayer(db, playerId)`: the client app shows it on the child's card (APP – Parents & Payments).
   · telling the family: OFF until an owner switches it on (settings/weekNotes.notify). While off, a note is saved and nothing is
     sent; the client app can still show it. Switched on, the family gets one notice with the three lines when the note is first
     written (not again on an edit).
   Nothing about money. No phone number, no e-mail address is returned by anything here. */
const CAL = require('./calendar');
const CC = require('./coachcal');
const SCHED = require('./schedule');
const S = require('./stripe');

const MAX = 400;
const line = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, MAX);
const weekOf = (today) => CAL.addDays(today, -((CAL.dow(today) + 6) % 7));   // the Monday of this week
const idOf = (week, pid) => `${week}_${pid}`;
const first = (v) => String(v || '').trim().split(/\s+/)[0] || '';
/* R-048 (Plan, Section 2): a short video clip or a drill, attached to the note as a LINK the coach pastes from the phone (a shared
   Google Drive, Google Photos, iCloud or YouTube link). The app has no file storage of its own, so a clip is not uploaded here;
   that needs Firebase Storage switched on for the project first. Only an https link to one of the hosts below is kept. */
const CLIP_HOSTS = ['drive.google.com', 'docs.google.com', 'photos.app.goo.gl', 'photos.google.com', 'youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com', 'icloud.com', 'www.icloud.com', 'share.icloud.com', 'vimeo.com', 'www.vimeo.com'];
function clipOf(v) {
  const raw = String(v == null ? '' : v).trim(); if (!raw) return '';
  let u = null; try { u = new URL(raw); } catch (e) { throw S.err(400, 'clip', 'That does not look like a link. Paste the share link of the video.'); }
  if (u.protocol !== 'https:' || raw.length > 400) throw S.err(400, 'clip', 'The link must start with https and be a normal share link.');
  if (!CLIP_HOSTS.includes(u.hostname.toLowerCase())) throw S.err(400, 'clip', 'Use a share link from Google Drive, Google Photos, iCloud, YouTube or Vimeo.');
  return u.toString();
}
/* SHARE WITH THE FAMILY (owner, Dec 19, 2026, 5:53 PM: "Once they are uploaded and edited, whether it's the assessments, the notes, or the
   videos, there has to be something where the coach approves and confirms that the parents can see it"). A note carries `shared`.
   The family side (forPlayer) is given only shared notes, and the family's notice goes out when the note is first shared, not when it
   is first saved. A note written before this rule has no `shared` field: it was already on the family's page, and it stays there. */
const shape = (x) => ({ player: x.player || '', name: x.name || '', week: x.week || '', worked: x.worked || '', win: x.win || '', next: x.next || '', clip: x.clip || '', coach: x.coach || '', byName: x.byName || '', at: x.at || 0, editedAt: x.editedAt || 0, shared: x.shared !== false, sharedAt: x.sharedAt || 0 });

async function notifyOn(db) { try { const d = await db.doc('settings/weekNotes').get(); return !!(d.exists && (d.data() || {}).notify === true); } catch (e) { return false; } }
async function setNotify(db, who, b) {
  if (!who || !who.owner) throw S.err(403, 'owner', 'Only an owner switches the weekly notes to families on or off.');
  const on = !!(b && b.on === true); await db.doc('settings/weekNotes').set({ notify: on, by: who.email || '', at: Date.now() }, { merge: true }); return { on };
}
async function notesOf(db, week) { const out = new Map(); try { (await db.collection('weekNotes').where('week', '==', week).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.player) out.set(x.player, shape(x)); }); } catch (e) { /* none yet */ } return out; }

/* whose players may this person write for? → { all: true } or { keys: [coach keys] } */
async function reach(db, who) { if (who.owner || who.admin) return { all: true, keys: [] }; const sc = await SCHED.scope(db, who); return { all: false, keys: sc.keys || [] }; }
const helps = (p, keys) => keys.some((k) => CC.sameCoach(k, p.coach) || CC.sameCoach(k, p.coach2) || CC.sameCoach(k, p.coach3));
const owns = (p, keys) => keys.some((k) => CC.sameCoach(k, p.coach));   // key first, the record's name second (see lib/myplayers.js)

/* the coach's list for this week: the players they are the ASSIGNED coach of, each with the note if it is written */
async function mine(db, who, today) {
  today = today || CAL.todayET(); const week = weekOf(today); const sc = await SCHED.scope(db, who);
  const keys = (who.owner || who.admin) ? (sc.own ? [sc.own] : []) : (sc.keys || []);
  const list = keys.length ? (await CC.roster(db)).filter((p) => helps(p, keys))   /* owner, Dec 20, 2026: the second and the third coach of a player write it too, not only the first */.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))).slice(0, 120) : [];
  const notes = await notesOf(db, week);
  const players = list.map((p) => ({ id: p.id, name: p.name || '', coach: first(p.coach), note: notes.get(p.id) || null }));
  return { week, today, max: MAX, notify: await notifyOn(db), players, done: players.filter((p) => p.note).length, due: players.filter((p) => !p.note).length };
}

async function save(db, who, b, today, deps) {
  today = today || CAL.todayET(); const week = weekOf(today); b = b || {};
  const pid = S.clean(b.player, 80); if (!pid) throw S.err(400, 'player', 'Which player?');
  const snap = await db.doc('players/' + pid).get(); if (!snap.exists) throw S.err(404, 'player', 'That player is not on the roster.');
  const p = Object.assign({ id: pid }, snap.data() || {});
  const r = await reach(db, who); if (!r.all && !helps(p, r.keys)) throw S.err(403, 'coach', 'The weekly note is written by the player\'s coach.');
  const worked = line(b.worked), win = line(b.win), next = line(b.next); const clip = clipOf(b.clip);
  if (!worked) throw S.err(400, 'worked', 'Write what you worked on this week.');
  if (!win && !next) throw S.err(400, 'more', 'Add a win or what is next, so the family has more than one line.');
  const ref = db.doc('weekNotes/' + idOf(week, pid)); const before = await ref.get(); const was = before.exists ? (before.data() || {}) : null; const now = (deps && deps.now) || Date.now();
  /* the coach the family reads on the note is the one who wrote it, when that is the player's second or third coach (App Testing, Dec 20, 2026:
     a note by the second coach was shown as the first coach's). Anyone else writing (an owner, a director) writes in the first coach's name.
     A later edit by another coach keeps the name of the one who wrote it. */
  let own = ''; try { own = (await SCHED.scope(db, who)).own || ''; } catch (e) { own = ''; }
  const wrote = own ? [p.coach, p.coach2, p.coach3].find((c) => c && CC.sameCoach(own, c)) : '';
  const credit = (was && was.coach) || first(wrote) || first(p.coach);
  const doc = { player: pid, name: p.name || '', week, worked, win, next, coach: credit, by: who.email || '', byName: who.name || '', at: was ? was.at || now : now };
  if (clip) doc.clip = clip;
  doc.shared = b.share === true ? true : b.share === false ? false : !!(was && was.shared !== false);
  if (doc.shared) { doc.sharedAt = (was && was.sharedAt) || now; doc.sharedBy = (was && was.sharedBy) || who.name || who.email || ''; }
  if (was) doc.editedAt = now; if (was && was.toldAt) doc.toldAt = was.toldAt;
  let told = false;
  /* the family hears it once, when the note is first shared with them, and only when the owners switched that on */
  if (doc.shared && !(was && was.toldAt) && deps && deps.tellFamily && await notifyOn(db)) {
    let email = ''; try { const c = await db.doc(`players/${pid}/private/contact`).get(); email = String((c.exists && (c.data() || {}).email) || '').trim().toLowerCase(); } catch (e) { email = ''; }
    if (email) { const kid = first(p.name) || 'your player'; const by = doc.coach ? 'Coach ' + doc.coach : 'the coach';
      const text = [`This week with ${kid}, from ${by}.`, `Worked on: ${worked}`, win ? `A win: ${win}` : '', next ? `Next: ${next}` : '', clip ? `Video: ${clip}` : ''].filter(Boolean).join('\n');
      try { await deps.tellFamily(email, { title: `${kid}'s week, from ${by}`, text }); doc.toldAt = now; told = true; } catch (e) { /* the note is kept; the app shows it */ } }
  }
  await ref.set(doc);
  return { ok: true, week, note: shape(doc), told };
}

/* the newest notes of one player that the coach shared with the family, newest first: for the child's card in the client app */
async function forPlayer(db, pid, n) {
  const out = []; try { (await db.collection('weekNotes').where('player', '==', String(pid || '')).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.shared !== false) out.push(shape(x)); }); } catch (e) { /* none */ }
  return out.sort((a, b) => String(b.week).localeCompare(String(a.week))).slice(0, Math.min(Math.max(Number(n) || 8, 1), 52));
}

/* Admin and the duty board: for each coach, how many of their players have this week's note, and who is still due */
async function overview(db, today, week) {
  today = today || CAL.todayET(); week = /^\d{4}-\d{2}-\d{2}$/.test(String(week || '')) ? weekOf(week) : weekOf(today);
  const roster = await CC.roster(db); const notes = await notesOf(db, week); const by = new Map(); let none = 0;
  for (const p of roster) { const c = first(p.coach); if (!c) { none++; continue; } if (!by.has(c)) by.set(c, { coach: c, players: 0, done: 0, due: [] }); const o = by.get(c); o.players++; if (notes.has(p.id)) o.done++; else if (o.due.length < 40) o.due.push(p.name || ''); }
  const coaches = Array.from(by.values()).sort((a, b) => (b.players - b.done) - (a.players - a.done) || a.coach.localeCompare(b.coach));
  return { week, today, notify: await notifyOn(db), coaches, players: coaches.reduce((n, c) => n + c.players, 0), done: coaches.reduce((n, c) => n + c.done, 0), noCoach: none,
    notes: Array.from(notes.values()).sort((a, b) => b.at - a.at).slice(0, 200) };
}

module.exports = { clipOf, CLIP_HOSTS, mine, save, forPlayer, overview, notifyOn, setNotify, weekOf, MAX };
