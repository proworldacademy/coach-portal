'use strict';
/* R-012 (Plan, Section 1; Antonio, Dec 18, 2026: "Either owner can approve."): a player who trains free, as a guest or on a
   tryout is flagged on the record, the flag is approved by an owner, an approved player is never billed for attendance, and
   attendance still counts them. "29% of fall Full Time sessions were free players."
   The flag lives on the player's record (players/<id>.comp). Asking is for the front desk, administrators and directors;
   approving or declining is for owners only; an owner who sets the flag approves it in the same step.
   Nothing here charges or refunds. */
const S = require('./stripe');

const KINDS = { free: 'Free', scholarship: 'Scholarship', guest: 'Guest', tryout: 'Tryout' };   // Scholarship is its own mark since Dec 22, 2026 (Antonio); it works like Free: an owner approves it, attendance counts, nothing is billed
/* the label coaches see on the name, once an owner approved it (their "(F)" in the notes was free or scholarship) */
const LABEL = { free: 'FREE', scholarship: 'SCHOLARSHIP', guest: 'GUEST', tryout: 'TRY-OUT' };
const labelOf = (p) => (p && p.comp && p.comp.status === 'approved' && LABEL[p.comp.kind]) || '';
const canAsk = (who) => !!(who && (who.owner || who.admin || who.director || who.role === 'desk' || who.billing));

async function read(db, pid) { const ref = db.doc('players/' + pid); const snap = await ref.get(); if (!pid || !snap.exists) throw S.err(404, 'player', 'That player is not on the roster.'); return { ref, p: snap.data() || {} }; }

async function set(db, who, body, now) {
  if (!canAsk(who)) throw S.err(403, 'staff', 'The front desk, administrators, directors and owners set this.');
  const kind = String((body && body.kind) || '').toLowerCase(); if (!KINDS[kind]) throw S.err(400, 'kind', 'Choose free, scholarship, guest or tryout.');
  const pid = S.clean(body && body.player, 60); const { ref, p } = await read(db, pid); const at = now || Date.now();
  const owner = who.owner === true;
  const comp = { kind, note: S.clean(body && body.note, 200), status: owner ? 'approved' : 'needs_approval', askedBy: who.email || '', askedByName: who.name || who.email || '', askedAt: at };
  if (owner) { comp.decidedBy = who.email || ''; comp.decidedByName = who.name || who.email || ''; comp.decidedAt = at; }
  await ref.set({ comp, updatedAt: at }, { merge: true });
  return { ok: true, player: pid, name: p.name || '', kind, words: KINDS[kind], status: comp.status };
}

async function decide(db, who, body, now) {
  if (!who || who.owner !== true) throw S.err(403, 'owner', 'Only an owner approves a free, scholarship, guest or tryout player.');
  const pid = S.clean(body && body.player, 60); const { ref, p } = await read(db, pid);
  if (!p.comp || !KINDS[p.comp.kind]) throw S.err(400, 'none', 'This player is not flagged.');
  const ok = !(body && body.ok === false); const at = now || Date.now();
  await ref.set({ comp: Object.assign({}, p.comp, { status: ok ? 'approved' : 'declined', decidedBy: who.email || '', decidedByName: who.name || who.email || '', decidedAt: at }), updatedAt: at }, { merge: true });
  return { ok: true, player: pid, name: p.name || '', status: ok ? 'approved' : 'declined' };
}

async function clear(db, who, body, now) {
  if (!canAsk(who)) throw S.err(403, 'staff', 'The front desk, administrators, directors and owners set this.');
  const pid = S.clean(body && body.player, 60); const { ref, p } = await read(db, pid);
  if (p.comp && p.comp.status === 'approved' && who.owner !== true) throw S.err(403, 'owner', 'An owner approved this. Only an owner takes it off.');
  await ref.set({ comp: null, updatedAt: now || Date.now() }, { merge: true });
  return { ok: true, player: pid, name: p.name || '', status: 'removed' };
}

/* every flagged player, the ones waiting first */
async function list(db) {
  let rows = []; try { rows = (await db.collection('players').get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})); } catch (e) { rows = []; }
  const out = rows.filter((p) => p.comp && KINDS[p.comp.kind] && p.status !== 'finished').map((p) => ({ player: p.id, name: p.name || '', kind: p.comp.kind, words: KINDS[p.comp.kind], status: p.comp.status || '', note: p.comp.note || '', askedBy: p.comp.askedByName || '', askedAt: p.comp.askedAt || 0, decidedBy: p.comp.decidedByName || '' }));
  const rank = { needs_approval: 0, declined: 1, approved: 2 };
  return { players: out.sort((a, b) => (rank[a.status] - rank[b.status]) || a.name.localeCompare(b.name)), waiting: out.filter((x) => x.status === 'needs_approval').length };
}

module.exports = { set, decide, clear, list, KINDS, labelOf };
