'use strict';
/* The enrollment agreement, accepted in the app (Antonio, Dec 31, 2026: "everybody ... accepts new terms with this app that we launch").
   Every parent who signs in accepts the current version once, before anything else opens. When the agreement changes, TERMS changes
   (lib/checkout.js, enroll/index.html, enroll/agreement.html) and everybody is asked again. Nobody on the team can accept for a family.
     agreements/<e-mail> { version, at, name, players: [ids], history: [the last 20] }   engine only */
const S = require('./stripe');
const { TERMS } = require('./checkout');
const refOf = (db, email) => db.doc('agreements/' + String(email || '').trim().toLowerCase());

async function status(db, email) { const s = await refOf(db, email).get(); const x = s.exists ? (s.data() || {}) : {}; return { version: TERMS, ok: x.version === TERMS, at: x.version === TERMS ? x.at || 0 : 0, name: x.version === TERMS ? x.name || '' : '' }; }
async function accept(db, who, body, players, now) {
  if (!body || body.agree !== true) throw S.err(400, 'agree', 'Tick the box to accept the agreement.');
  if (body.version !== TERMS) throw S.err(409, 'version', 'The agreement has changed. Please read the new one.');
  const name = S.clean(body.name, 80).trim(); if (!/\S\s+\S/.test(name)) throw S.err(400, 'name', 'Write your first and last name.');       // typed by the parent, like a signature
  const at = now || Date.now(); const ref = refOf(db, who.email);
  await db.runTransaction(async (t) => { const s = await t.get(ref); const old = s.exists ? (s.data() || {}) : {}; if (old.version === TERMS) return;       // accepted already: the first date stays
    const line = { version: TERMS, at, name, players: (players || []).map((p) => p.id).slice(0, 20) }; t.set(ref, Object.assign({}, line, { history: [line].concat(old.history || []).slice(0, 20) })); });
  return Object.assign({ accepted: true }, await status(db, who.email));
}
module.exports = { status, accept };
