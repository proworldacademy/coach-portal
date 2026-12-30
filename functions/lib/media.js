'use strict';
/* May we show this player in our marketing? (Antonio, Dec 30, 2026: "yes, add it"; the privacy policy promises it.)
   A separate yes or no from the parent before a player's name, photo or video is used on the website, on social media or in an ad.
   It starts empty, it never blocks an enrollment, and the parent changes it any time in Your account. No answer counts as no.
     players/<id>/private/media { answer: 'yes' | 'no', at, by, email, source: 'enrollment' | 'family', history: [the last 20] }   engine only
     enrollMedia/<payment id>   the answer on the form, waiting for its player (like enrollCare)
     familyPrefs/<e-mail>.mediaAskedAt   a family already here is asked once in the app; "Not now" is not asked again */
const S = require('./stripe');
const answerOf = (v) => (v === true || v === 'yes' ? 'yes' : v === false || v === 'no' ? 'no' : '');
const idOf = (id) => String(id || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 200);
const refOf = (db, pid) => db.doc(`players/${pid}/private/media`);

async function write(db, pid, answer, who, source, now) {
  const at = now || Date.now(); const line = { answer, at, by: S.clean(who && who.name, 80), email: S.clean(who && who.email, 120).toLowerCase(), source };
  return db.runTransaction(async (t) => { const s = await t.get(refOf(db, pid)); const old = s.exists ? (s.data() || {}) : {}; if (source === 'enrollment' && old.at > at) return old.answer || ''; if (source === 'enrollment' && answer === 'yes' && old.answer === 'no' && old.email !== line.email) return 'no';   // a form filled in by somebody else never undoes a parent's no
    t.set(refOf(db, pid), Object.assign({}, line, { history: [line].concat(old.history || []).slice(0, 20) })); return answer; });
}
async function stash(db, sessionId, answer, who, now) {
  const a = answerOf(answer); if (!db || !sessionId || !a) return false;
  await db.doc('enrollMedia/' + idOf(sessionId)).set({ answer: a, by: S.clean(who && who.name, 80), email: S.clean(who && who.email, 120), at: now || Date.now() }); return true;
}
async function claim(db, sessionId, playerId) {
  if (!db || !sessionId || !playerId) return false;
  const ref = db.doc('enrollMedia/' + idOf(sessionId)); const s = await ref.get(); if (!s.exists) return false; const x = s.data() || {}; const a = answerOf(x.answer);
  if (a) await write(db, playerId, a, { name: x.by, email: x.email }, 'enrollment', x.at); await ref.delete(); return !!a;
}
/* the parent's answer from the app. The caller has already checked that the player is this parent's. */
async function save(db, playerId, answer, who, now) { const a = answerOf(answer); if (!a) throw S.err(400, 'answer', 'Yes or no?'); return { ok: true, answer: await write(db, playerId, a, who, 'family', now) }; }
async function later(db, email, now) { await db.doc('familyPrefs/' + String(email).toLowerCase()).set({ mediaAskedAt: now || Date.now() }, { merge: true }); return { ok: true }; }
/* what the family page shows: each player's answer, and whether to ask */
async function forFamily(db, email, players) {
  const list = (players || []).filter((p) => p.status !== 'finished'); const answers = {}; if (!list.length) return { answers, ask: false };
  await Promise.all(list.map(async (p) => { const s = await refOf(db, p.id).get(); answers[p.id] = s.exists ? answerOf((s.data() || {}).answer) : ''; }));
  const pr = await db.doc('familyPrefs/' + String(email).toLowerCase()).get();
  return { answers, ask: Object.values(answers).some((a) => !a) && !(pr.exists && (pr.data() || {}).mediaAskedAt) };
}
module.exports = { answerOf, stash, claim, save, later, forFamily };
