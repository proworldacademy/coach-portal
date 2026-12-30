'use strict';
/* Photos and videos in our marketing (Antonio, Dec 30, 2026, 3:05 PM: "If you sign up, you're part of it, and unless you don't want to,
   then you have to send a request"). It is part of the enrollment agreement (/enroll/agreement, version 2026-12-30). A family that does
   not want it sends a request, in Your account or to the office, and the player is marked. Only 'no' means anything: do not show.
     players/<id>/private/media { answer: 'no' (or 'yes' = taken back), at, by, email, source: 'family' | 'owner', history: [the last 20] }   engine only */
const S = require('./stripe');
const answerOf = (v) => (v === true || v === 'yes' ? 'yes' : v === false || v === 'no' ? 'no' : '');
const refOf = (db, pid) => db.doc(`players/${pid}/private/media`);

function put(t, ref, old, answer, who, source, at) {
  const line = { answer, at, by: S.clean(who && who.name, 80), email: S.clean(who && who.email, 120).toLowerCase(), source };
  t.set(ref, Object.assign({}, line, { history: [line].concat(old.history || []).slice(0, 20) }));
}
/* the parent's answer from the app. The caller has already checked that the player is this parent's. */
async function save(db, playerId, answer, who, now, source) { const a = answerOf(answer); if (!a) throw S.err(400, 'answer', 'Yes or no?'); await db.runTransaction(async (t) => { const s = await t.get(refOf(db, playerId)); put(t, refOf(db, playerId), s.exists ? (s.data() || {}) : {}, a, who, source || 'family', now || Date.now()); }); return { ok: true, answer: a }; }
/* what the family page shows: the players who asked not to be shown */
async function forFamily(db, players) {
  const no = {}; await Promise.all((players || []).map(async (p) => { const s = await refOf(db, p.id).get(); if (s.exists && answerOf((s.data() || {}).answer) === 'no') no[p.id] = true; })); return { no };
}
module.exports = { answerOf, save, forFamily };
