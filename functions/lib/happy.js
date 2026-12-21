'use strict';
/* R-051, the monthly happiness check (Plan, Section 2): one tap a month per family, a score from 1 to 5 and an optional comment.
   The parent sees the card on Home from the 15th of the month (away from the charge on the 1st) until they answer; "Not now" hides
   it for three days. One answer per family per month: happiness/<YYYY-MM>_<e-mail>. A second tap in the same month replaces the
   first, so a parent can add the comment after the score. A score of 1 or 2 is told to the front desk at once.
   The team's side (GET /admin/happiness) gets the answers, the average per month and the average per program and per coach. */
const S = require('./stripe');

const FROM_DAY = 15; const LATER_MS = 3 * 24 * 3600 * 1000; const LOW = 2;
const keyOf = (email) => String(email || '').toLowerCase().replace(/[^a-z0-9@._+-]/g, '_').slice(0, 150);
const monthOf = (today) => String(today || '').slice(0, 7);
const idOf = (today, email) => monthOf(today) + '_' + keyOf(email);

/* is the card shown? `member` = the family has a child who is training */
async function due(db, email, today, member, now) {
  if (!db || !email || !member || Number(String(today).slice(8, 10)) < FROM_DAY) return { due: false };
  const snap = await db.doc('happiness/' + idOf(today, email)).get(); const d = snap.exists ? (snap.data() || {}) : null;
  if (d && d.score) return { due: false, month: monthOf(today), score: d.score };
  if (d && d.laterAt && (now || Date.now()) - d.laterAt < LATER_MS) return { due: false };
  return { due: true, month: monthOf(today) };
}
/* players: [{ id, name, program, coach }] as the family's own page has them */
async function save(db, who, today, b, players, deps) {
  const ref = db.doc('happiness/' + idOf(today, who.email)); const now = (deps && deps.now) || Date.now();
  if (b && b.later === true) { await ref.set({ email: String(who.email).toLowerCase(), month: monthOf(today), laterAt: now }, { merge: true }); return { ok: true, later: true }; }
  const score = Math.round(Number(b && b.score)); if (!(score >= 1 && score <= 5)) throw S.err(400, 'score', 'Tap a number from 1 to 5.');
  const note = S.clean(b.note, 600); const before = await ref.get(); const was = before.exists ? (before.data() || {}) : {};
  await ref.set({ email: String(who.email).toLowerCase(), name: S.clean(who.name, 100), month: monthOf(today), score, note, at: now,
    players: (players || []).slice(0, 12).map((p) => ({ id: String(p.id || ''), name: S.clean(p.name, 80), program: S.clean(p.program, 80), coach: S.clean(p.coach, 60) })) }, { merge: true });
  /* the desk hears a low score once, and again only when a comment is added to it */
  if (score <= LOW && deps && deps.tellDesk && (!(was.score <= LOW) || (note && note !== was.note))) {
    try { await deps.tellDesk(`${S.clean(who.name, 100) || 'A family'} answered the monthly check with ${score} of 5${note ? `: "${note}"` : ' (no comment)'}. Players: ${(players || []).map((p) => p.name).filter(Boolean).join(', ') || 'none on file'}.`); } catch (e) { /* the answer is kept either way */ }
  }
  /* the directors hear both ends (owners, Dec 20, 2026: "tell the director when a family is unhappy and when a family is very happy"):
     a low score, and a 5. Once per answer, to the directors of the players' coaches. */
  const HIGH = 5; const lowNow = score <= LOW && (!(was.score <= LOW) || (note && note !== was.note)); const highNow = score >= HIGH && !(was.score >= HIGH);
  if ((lowNow || highNow) && deps && deps.tellDirectors) {
    const coaches = Array.from(new Set((players || []).map((p) => S.clean(p.coach, 60)).filter(Boolean)));
    const kids = (players || []).map((p) => p.name).filter(Boolean).join(', ') || 'none on file';
    const text = lowNow ? `Unhappy family: ${S.clean(who.name, 100) || 'A family'} answered the monthly check with ${score} of 5${note ? `: "${note}"` : ' (no comment)'}. Players: ${kids}${coaches.length ? '. Coach: ' + coaches.join(', ') : ''}. Please reach out this week.`
      : `Very happy family: ${S.clean(who.name, 100) || 'A family'} answered the monthly check with 5 of 5${note ? `: "${note}"` : ''}. Players: ${kids}${coaches.length ? '. Coach: ' + coaches.join(', ') : ''}.`;
    try { await deps.tellDirectors(coaches, text); } catch (e) { /* the answer is kept either way */ }
  }
  return { ok: true, score, note };
}
function avg(rows) { return rows.length ? Math.round(rows.reduce((n, r) => n + r.score, 0) / rows.length * 10) / 10 : null; }
function group(rows, of) { const m = new Map(); rows.forEach((r) => { new Set((r.players || []).map(of).filter(Boolean)).forEach((k) => { if (!m.has(k)) m.set(k, []); m.get(k).push(r); }); }); return Array.from(m.entries()).map(([name, rs]) => ({ name, answers: rs.length, average: avg(rs), low: rs.filter((r) => r.score <= LOW).length })).sort((a, b) => a.average - b.average); }
/* the team's view: the answers of the last `months` months, newest first */
async function list(db, today, months) {
  const n = Math.min(Math.max(Number(months) || 6, 1), 24); const [y, m] = monthOf(today).split('-').map(Number); const d = new Date(Date.UTC(y, m - n, 1)); const from = d.toISOString().slice(0, 7);
  const snap = await db.collection('happiness').where('month', '>=', from).get(); const rows = [];
  snap.forEach((s) => { const x = s.data() || {}; if (x.score) rows.push({ month: x.month, name: x.name || '', email: x.email || '', score: x.score, note: x.note || '', at: x.at || 0, players: x.players || [] }); });
  rows.sort((a, b) => b.at - a.at);
  const byMonth = Array.from(new Set(rows.map((r) => r.month))).sort().reverse().map((mo) => { const rs = rows.filter((r) => r.month === mo); return { month: mo, answers: rs.length, average: avg(rs), low: rs.filter((r) => r.score <= LOW).length }; });
  return { rows, months: byMonth, programs: group(rows, (p) => p.program), coaches: group(rows, (p) => p.coach) };
}
module.exports = { due, save, list, FROM_DAY, LOW };
