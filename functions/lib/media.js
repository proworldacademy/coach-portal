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

function put(t, ref, old, answer, who, source, at) {
  const line = { answer, at, by: S.clean(who && who.name, 80), email: S.clean(who && who.email, 120).toLowerCase(), source };
  t.set(ref, Object.assign({}, line, { history: [line].concat(old.history || []).slice(0, 20) }));
}
async function stash(db, sessionId, answer, who, now) {
  const a = answerOf(answer); if (!db || !sessionId || !a) return false;
  await db.doc('enrollMedia/' + idOf(sessionId)).set({ answer: a, by: S.clean(who && who.name, 80), email: S.clean(who && who.email, 120).toLowerCase(), at: now || Date.now() }); return true;
}
/* The form's answer, once the enrollment has its player. Anybody can fill in the form and a child is found by name, so for a child who was
   here before, a "yes" from the form does not count: the app asks the family. A "no" always counts. A signed-in parent's own answer is
   saved by the route itself (index.js, /family/enroll/pay). */
async function claim(db, sessionId, playerId, opts) {
  if (!db || !sessionId || !playerId) return false; const isNew = !!(opts && opts.created);
  const ref = db.doc('enrollMedia/' + idOf(sessionId)); if (!(await ref.get()).exists) return false;
  return db.runTransaction(async (t) => {
    const w = await t.get(ref); if (!w.exists) return false; const x = w.data() || {}; const a = answerOf(x.answer); const s = await t.get(refOf(db, playerId)); const old = s.exists ? (s.data() || {}) : {};
    const use = !!a && !(Number(old.at) > Number(x.at)) && (a === 'no' || (isNew && !old.answer));
    if (use) put(t, refOf(db, playerId), old, a, { name: x.by, email: x.email }, 'enrollment', x.at || Date.now()); t.delete(ref); return use;
  });
}
/* a form that was never paid: its waiting answer goes after a week */
async function sweep(db, now) { const old = (now || Date.now()) - 7 * 86400000; let n = 0; for (const d of (await db.collection('enrollMedia').where('at', '<', old).get()).docs) { await d.ref.delete(); n++; } return n; }
/* the parent's answer from the app. The caller has already checked that the player is this parent's. */
async function save(db, playerId, answer, who, now) { const a = answerOf(answer); if (!a) throw S.err(400, 'answer', 'Yes or no?'); await db.runTransaction(async (t) => { const s = await t.get(refOf(db, playerId)); put(t, refOf(db, playerId), s.exists ? (s.data() || {}) : {}, a, who, 'family', now || Date.now()); }); return { ok: true, answer: a }; }
async function later(db, email, now) { await db.doc('familyPrefs/' + String(email).toLowerCase()).set({ mediaAskedAt: now || Date.now() }, { merge: true }); return { ok: true }; }
/* what the family page shows: each player's answer, and whether to ask */
async function forFamily(db, email, players) {
  const list = players || []; const answers = {}; const here = list.filter((p) => p.status !== 'finished').map((p) => p.id); if (!list.length) return { answers, ask: false };
  await Promise.all(list.map(async (p) => { const s = await refOf(db, p.id).get(); const a = s.exists ? answerOf((s.data() || {}).answer) : ''; if (a || here.includes(p.id)) answers[p.id] = a; }));      // a player who left keeps the row once answered: a yes can always be taken back
  const pr = await db.doc('familyPrefs/' + String(email).toLowerCase()).get();
  return { answers, ask: here.some((id) => !answers[id]) && !(pr.exists && (pr.data() || {}).mediaAskedAt) };
}
module.exports = { answerOf, stash, claim, sweep, save, later, forFamily };
