/* R-050 (Plan, Section 2): "Parent notified of each new note or report; quiet hours respected."
   A weekly note already tells the family the moment the coach sends it (PR 327: the bell line, and a push when "Coach notes" is on).
   A REPORT (an assessment the coach marked final and sent to the parents) told nobody: the coach portal writes it straight to the
   record, so no route saw it. This looks every ten minutes for reports sent since the last look and tells the parent once:
   a line behind the bell and a push, under the same "Coach notes" switch. No e-mail (owner, Dec 18: notes show in the app only).
   Quiet at night: a parent who asked for quiet nights (9 pm to 6 am) is told at the first look after 6 am, not dropped.
   The first run only takes stock: every report already sent counts as told, so nobody gets a pile of old news.
   A run that finds a crowd of "new" reports at once (a data change, not coaches at work) takes stock again and tells nobody. */
'use strict';
const CROWD = 40; const PER_RUN = 25;
const first = (s) => String(s || '').trim().split(/\s+/)[0] || '';
const TITLES = { quarterly: 'quarterly report', monthly: 'monthly report', initial: 'first assessment' };

/* deps: contact(playerId) → { email, name } · wants(email) → boolean · quietNow(email) → boolean · tell(email, { title, body, url, tag }) */
async function run(db, deps, now) {
  const ref = db.doc('reportNotices/state'); const snap = await ref.get(); const st = snap.exists ? (snap.data() || {}) : null;
  let docs = []; try { docs = (await db.collection('assessments').where('sentToParents', '==', true).get()).docs; } catch (e) { return { ok: false }; }
  docs = docs.filter((d) => (d.data() || {}).status === 'final');
  const stock = () => Object.fromEntries(docs.map((d) => [d.id, now]));
  if (!st) { await ref.set({ told: stock(), since: now }); return { ok: true, first: true, known: docs.length, told: 0 }; }
  const told = Object.assign({}, st.told || {}); const fresh = docs.filter((d) => !told[d.id]);
  if (fresh.length > CROWD) { await ref.set({ told: stock(), since: st.since || now, crowdAt: now, crowd: fresh.length }); return { ok: true, crowd: fresh.length, told: 0 }; }
  const out = { ok: true, fresh: fresh.length, told: 0, waiting: 0, off: 0, nobody: 0 };
  for (const d of fresh.slice(0, PER_RUN)) {
    const a = d.data() || {}; let c = {}; try { c = (await deps.contact(a.playerId)) || {}; } catch (e) { c = {}; }
    const email = String(c.email || '').trim().toLowerCase();
    if (!email) { told[d.id] = now; out.nobody++; continue; }
    let wants = true; try { wants = (await deps.wants(email)) !== false; } catch (e) { wants = true; }
    if (!wants) { told[d.id] = now; out.off++; continue; }
    let quiet = false; try { quiet = (await deps.quietNow(email)) === true; } catch (e) { quiet = false; }
    if (quiet) { out.waiting++; continue; }                       // told at the first look after the quiet hours
    const kid = first(c.name || a.playerName) || 'your player'; const coach = first(a.coach); const what = TITLES[a.type] || 'report';
    try { await deps.tell(email, { title: `New report for ${kid}`, body: `${coach ? 'Coach ' + coach : 'The coach'} sent ${kid}'s ${what}. It is on ${kid}'s page in the app.`, url: '/family#reports', tag: 'report' }); out.told++; } catch (e) { /* counted as told: never twice */ }
    told[d.id] = now;
  }
  await ref.set({ told, since: st.since || now, lastAt: now }, { merge: false });
  return out;
}
module.exports = { run, CROWD, PER_RUN };
