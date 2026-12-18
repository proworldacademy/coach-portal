'use strict';
/* Emergency contact and "anything we should know" (owner, Dec 17, 2026: "yes: emergency contact and medical notes ... it doesn't
   have to be mandatory, just if they want to tell us something in particular", F-24).
   Asked on the enrollment form, never required. What the parent writes is kept with the player's private details
   (players/<id>/private/care), next to the parent's contact, where the team opens it from the player's page. It never goes to Stripe,
   never into a message or a log line. Between the form and the payment it waits under the payment's own id and is moved to the
   player when the enrollment is recorded. */
const S = require('./stripe');

function clean(c) {
  c = c || {};
  const out = { name: S.clean(c.name, 80), phone: S.clean(c.phone, 30), notes: S.clean(c.notes, 600) };
  return out.name || out.phone || out.notes ? out : null;
}
const idOf = (sessionId) => String(sessionId || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 200);

async function stash(db, sessionId, care) {
  const c = clean(care); if (!db || !sessionId || !c) return false;
  await db.doc('enrollCare/' + idOf(sessionId)).set(Object.assign({ at: Date.now() }, c));
  return true;
}
/* called once the enrollment has its player: what waited is written on the player and the waiting copy is removed */
async function claim(db, sessionId, playerId) {
  if (!db || !sessionId || !playerId) return false;
  const ref = db.doc('enrollCare/' + idOf(sessionId)); const snap = await ref.get(); if (!snap.exists) return false;
  const c = clean(snap.data()); if (c) await db.doc(`players/${playerId}/private/care`).set({ emergencyName: c.name, emergencyPhone: c.phone, notes: c.notes, source: 'enrollment', updatedAt: Date.now() }, { merge: true });
  await ref.delete();
  return !!c;
}
/* The parent's own view (Dec 17, 2026): read and change what is on file for a child of theirs. The caller has already checked the
   child is this parent's. An empty form clears it. */
async function read(db, playerId) {
  const snap = await db.doc(`players/${playerId}/private/care`).get(); const d = snap.exists ? (snap.data() || {}) : {};
  return { name: String(d.emergencyName || ''), phone: String(d.emergencyPhone || ''), notes: String(d.notes || '') };
}
async function save(db, playerId, care) {
  const c = clean(care) || { name: '', phone: '', notes: '' };
  await db.doc(`players/${playerId}/private/care`).set({ emergencyName: c.name, emergencyPhone: c.phone, notes: c.notes, source: 'family', updatedAt: Date.now() }, { merge: true });
  return c;
}
module.exports = { clean, stash, claim, read, save };
