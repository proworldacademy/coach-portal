/* The renewal list (R-022, Dec 18, 2026): what the next monthly charge will be, one line per plan, before it happens.
   Read-only: this changes nothing about when or whether a plan is charged. Every monthly plan still charges by itself on its date.
   Built from the plans Admin already reads (ADMIN.overview) and the families' open requests (familyRequests).
   state: 'charges' (will be charged), 'waiting' (waits for Admin's approval: not charged), 'hold' (on hold: not charged), 'paused' (collection paused), 'ending' (ends, no next charge),
          'unpaid' (the last charge has not gone through). */
const usd = (c) => '$' + (Number.isInteger(c / 100) ? c / 100 : (c / 100).toFixed(2));

function stateOf(s) {
  if (s.cancelAtPeriodEnd || s.status === 'canceled') return 'ending';
  if (s.hold) return 'hold';
  if (s.renewalWait) return 'waiting';                                       // kept from charging until Admin approves (the approval step)
  if (s.paused) return 'paused';
  if (s.status === 'past_due' || s.status === 'unpaid' || s.status === 'incomplete') return 'unpaid';
  return 'charges';
}

/* subs: ADMIN.overview(...).subscriptions; requests: familyRequests docs; today: YYYY-MM-DD; opts.tests: include the test plans */
function list(subs, requests, today, opts) {
  opts = opts || {};
  const open = (requests || []).filter((r) => (r.state || 'open') === 'open' && ['pause', 'cancel', 'days', 'program'].includes(r.kind));
  const rows = (subs || []).filter((s) => s && s.status !== 'canceled' && s.status !== 'incomplete_expired' && (opts.tests || !s.test)).map((s) => {
    const state = stateOf(s); const email = String((s.customer && s.customer.email) || '').toLowerCase();
    const first = String(s.player || '').trim().split(/\s+/)[0].toLowerCase();
    const reqs = open.filter((r) => String(r.email || '').toLowerCase() === email && (!r.playerName || !first || String(r.playerName).trim().split(/\s+/)[0].toLowerCase() === first))
      .map((r) => ({ id: r.id || '', kind: r.kind, text: String(r.text || '').slice(0, 200), when: r.when || '', at: r.at || 0 }));
    const date = state === 'waiting' ? s.renewalWait : s.next && s.next.date ? s.next.date : ''; const cents = state === 'charges' && s.next && s.next.cents ? s.next.cents : 0;
    const approved = !!(date && ((opts.approved && opts.approved.has(`${s.id}_${date}`)) || s.renewalApproved === date));
    return { approved, late: state === 'waiting' && !!date && date <= today, id: s.id, family: (s.customer && s.customer.name) || s.parent || '', email, player: s.player || '', program: s.program || '', plan: s.plan || '', date, cents, would: s.next && s.next.cents ? s.next.cents : 0, state, test: !!s.test, requests: reqs };
  }).sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.family.localeCompare(b.family) || a.player.localeCompare(b.player));
  const byDate = {}; rows.forEach((r) => { if (r.state === 'charges' && r.date) { const d = byDate[r.date] = byDate[r.date] || { date: r.date, count: 0, cents: 0 }; d.count++; d.cents += r.cents; } });
  const dates = Object.values(byDate).sort((a, b) => a.date.localeCompare(b.date));
  const n = (st) => rows.filter((r) => r.state === st).length;
  /* F-113 (Dec 20, 2026): the tile counted 5 plans and the list read "No monthly plan on file": the 5 were staff test plans, left out here unless asked for. The list now says how many it left out. */
  const hiddenTests = opts.tests ? 0 : (subs || []).filter((x) => x && x.status !== 'canceled' && x.status !== 'incomplete_expired' && x.test).length;
  return { today, rows, dates, hiddenTests, next: dates.find((d) => d.date >= today) || null,
    counts: { charges: n('charges'), waiting: n('waiting'), hold: n('hold'), paused: n('paused'), ending: n('ending'), unpaid: n('unpaid'), withRequest: rows.filter((r) => r.requests.length).length },
    waitingTotal: rows.filter((r) => r.state === 'waiting').reduce((t, r) => t + r.would, 0),
    total: rows.reduce((t, r) => t + r.cents, 0), totalText: usd(rows.reduce((t, r) => t + r.cents, 0)) };
}

/* ---------------------------------------------------------------------------------------------------------------------------
   The approval step (owner rule, Dec 18, 2026, 8:49 AM): "They have to do it manually in the beginning ... they have to approve."
   A monthly plan is charged only once Admin approved its next charge. Not approved by the charge date: NOT charged, and Admin is
   reminded every day until someone approves. Later the owners can switch the step off and plans charge by themselves again.

   SWITCHED OFF BY DEFAULT (settings/renewals: { on, tests, listDays }). While off nothing here touches a plan.
     on:    the families' monthly plans go through approval
     tests: the staff test plans go through approval (so the step can be tried without touching a real family)
   How a plan is kept from charging: Stripe's own pause, "keep as draft". The invoice of the new month is still made, as a draft,
   and nothing is charged. On approval the pause comes off; a draft already made is finalized and charged at once. The plan carries
   renewal_wait = the charge date it waits for. A plan on hold, ending, or paused by something else (a break month) is left alone.
   The late-fee job only looks at open invoices, so a plan waiting for approval never gets a late fee. */
const CAT = require('./catalog');
const CAL = require('./calendar');
const S = require('./stripe');
const LIST_DAYS = 7;
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const daysTo = (a, b) => { const pa = CAL.parts(a), pb = CAL.parts(b); return Math.round((Date.UTC(pb.y, pb.m, pb.d) - Date.UTC(pa.y, pa.m, pa.d)) / 86400000); };
const approvalId = (subId, date) => `${subId}_${date}`;

async function config(db) {
  let d = {}; try { const snap = await db.doc('settings/renewals').get(); d = snap.exists ? (snap.data() || {}) : {}; } catch (e) { d = {}; }
  const n = Math.round(Number(d.listDays)); return { on: d.on === true, tests: d.tests === true, listDays: n >= 1 && n <= 20 ? n : LIST_DAYS };
}
async function setConfig(db, who, body) {
  const cur = await config(db); const next = { on: body.on === undefined ? cur.on : body.on === true, tests: body.tests === undefined ? cur.tests : body.tests === true, listDays: body.listDays === undefined ? cur.listDays : Math.min(20, Math.max(1, Math.round(Number(body.listDays)) || LIST_DAYS)) };
  await db.doc('settings/renewals').set(Object.assign({}, next, { by: (who && who.email) || '', at: Date.now() }), { merge: true });
  return next;
}
/* which plans the step covers: the price's lookup key tells a family plan from a staff test plan */
function lookupsOf() {
  const real = new Set(), test = new Set();
  for (const p of CAT.PROGRAMS) for (const pl of (p.plans || [])) { if (!pl.lookup) continue; (p.hidden ? test : real).add(pl.lookup); }
  return { real, test };
}
function covered(sub, cfg, sets) {
  const it = sub.items && sub.items.data && sub.items.data[0]; const key = it && it.price && it.price.lookup_key; if (!key) return false;
  return (cfg.on && sets.real.has(key)) || (cfg.tests && sets.test.has(key));
}
const waitOf = (sub) => { const w = sub.metadata && sub.metadata.renewal_wait; return isDay(w) ? w : ''; };
const ours = (sub) => !!(sub.pause_collection && sub.pause_collection.behavior === 'keep_as_draft' && waitOf(sub));
const amountOf = (sub) => { const it = sub.items && sub.items.data && sub.items.data[0]; return (it && it.price && it.price.unit_amount) || 0; };

async function approvedSet(db) {
  const out = new Set(); try { (await db.collection('renewalApprovals').get()).docs.forEach((d) => out.add(d.id)); } catch (e) { /* none */ }
  return out;
}
/* the pause comes off; a draft already made for this plan is finalized and charged now */
async function release(stripe, sub, log) {
  const out = { subscription: sub.id, charged: [], failed: [] };
  await stripe.subscriptions.update(sub.id, { pause_collection: '', metadata: { renewal_wait: '', renewal_approved: waitOf(sub) } });
  let drafts = []; try { for await (const inv of stripe.invoices.list({ subscription: sub.id, status: 'draft', limit: 20 })) drafts.push(inv); } catch (e) { drafts = []; }
  for (const inv of drafts) {
    try { await stripe.invoices.finalizeInvoice(inv.id, { auto_advance: true }); const paid = await stripe.invoices.pay(inv.id); out.charged.push({ invoice: inv.id, cents: (paid && paid.amount_paid) || inv.amount_due || 0 }); if (log) log(`renewal charged after approval ${sub.id} ${inv.id}`); }
    catch (e) { out.failed.push({ invoice: inv.id, message: String((e && e.message) || e).slice(0, 200) }); if (log) log(`renewal charge failed ${sub.id} ${inv.id}`); }   // the invoice is open now: the usual retries and late policy take it from here
  }
  return out;
}

/* Every morning. Returns what waits for approval (for the reminder) and what was done. */
async function tick(stripe, db, today, log) {
  const cfg = await config(db); const report = { on: cfg.on, tests: cfg.tests, checked: 0, held: [], waiting: [], released: [], charged: [], failed: [], errors: [] };
  if (!cfg.on && !cfg.tests) return report;
  const sets = lookupsOf(); const approved = await approvedSet(db);
  for (const status of ['active', 'trialing', 'past_due']) {
    for await (const sub of stripe.subscriptions.list({ status, limit: 100, expand: ['data.items.data.price', 'data.customer'] })) {
      report.checked++;
      try {
        if (!covered(sub, cfg, sets)) continue;
        const m = sub.metadata || {}; const wait = waitOf(sub); const c = sub.customer && typeof sub.customer === 'object' ? sub.customer : {};
        const line = (date) => ({ subscription: sub.id, date, cents: amountOf(sub), player: m.player || '', family: c.name || m.parent || '', email: String(c.email || '').toLowerCase() });
        if (wait && ours(sub)) {                                             // already waiting: approved since? then let it go
          if (approved.has(approvalId(sub.id, wait))) { const r = await release(stripe, sub, log); report.released.push(sub.id); report.charged.push(...r.charged); report.failed.push(...r.failed); }
          else report.waiting.push(Object.assign(line(wait), { late: wait <= today }));
          continue;
        }
        if (sub.cancel_at_period_end || m.hold === 'true' || sub.pause_collection) continue;       // ending, on hold, or paused by something else
        const end = S.periodEnd(sub); if (!end) continue; const next = CAL.dateOfUnixET(end); const lead = daysTo(today, next);
        if (lead < 0 || lead > cfg.listDays) continue;                        // not on the list yet
        if (approved.has(approvalId(sub.id, next))) continue;                 // approved ahead: charges by itself on its date
        await stripe.subscriptions.update(sub.id, { pause_collection: { behavior: 'keep_as_draft' }, metadata: { renewal_wait: next } }, { idempotencyKey: `renewal_wait_${sub.id}_${next}` });
        report.held.push(sub.id); report.waiting.push(Object.assign(line(next), { late: false }));
        if (log) log(`renewal waits for approval ${sub.id} ${next}`);
      } catch (e) { report.errors.push({ subscription: sub.id, message: String((e && e.message) || e).slice(0, 200) }); }
    }
  }
  return report;
}

/* Admin approves: one plan, several, or everything on the list. body: { ids: [subscription ids] } or { all: true } */
async function approve(stripe, db, who, body, today, log) {
  const cfg = await config(db); if (!cfg.on && !cfg.tests) throw S.err(409, 'off', 'Renewal approval is switched off: plans charge by themselves.');
  const sets = lookupsOf(); const want = Array.isArray(body && body.ids) ? body.ids.map((x) => S.clean(x, 80)).filter(Boolean) : []; const all = body && body.all === true;
  if (!all && !want.length) throw S.err(400, 'which', 'Which renewals? Pick them from the list.');
  const out = { approved: [], charged: [], failed: [], skipped: [] }; const at = Date.now();
  const one = async (sub) => {
    if (!covered(sub, cfg, sets)) { out.skipped.push(sub.id); return; }
    const end = S.periodEnd(sub); const date = waitOf(sub) || (end ? CAL.dateOfUnixET(end) : ''); if (!date) { out.skipped.push(sub.id); return; }
    if (!waitOf(sub) && (daysTo(today, date) > cfg.listDays || daysTo(today, date) < 0)) { out.skipped.push(sub.id); return; }      // not on the list yet
    await db.doc('renewalApprovals/' + approvalId(sub.id, date)).set({ subscription: sub.id, date, cents: amountOf(sub), by: (who && who.email) || '', byName: (who && who.name) || '', at });
    out.approved.push({ subscription: sub.id, date });
    if (ours(sub)) { const r = await release(stripe, sub, log); out.charged.push(...r.charged); out.failed.push(...r.failed); }
  };
  if (all) { for (const status of ['active', 'trialing', 'past_due']) for await (const sub of stripe.subscriptions.list({ status, limit: 100, expand: ['data.items.data.price'] })) { if (sub.cancel_at_period_end || (sub.metadata || {}).hold === 'true' || (sub.pause_collection && !ours(sub))) continue; try { await one(sub); } catch (e) { out.failed.push({ subscription: sub.id, message: String((e && e.message) || e).slice(0, 200) }); } } }
  else for (const id of want) { try { await one(await stripe.subscriptions.retrieve(id, { expand: ['items.data.price'] })); } catch (e) { out.failed.push({ subscription: id, message: String((e && e.message) || e).slice(0, 200) }); } }
  return out;
}

/* the words of the daily reminder, or '' when nothing waits */
function reminder(report) {
  const w = (report && report.waiting) || []; if (!w.length) return '';
  const total = w.reduce((t, x) => t + (x.cents || 0), 0); const late = w.filter((x) => x.late).length; const first = w.map((x) => x.date).sort()[0];
  return `${w.length} renewal${w.length === 1 ? '' : 's'} wait${w.length === 1 ? 's' : ''} for approval (${usd(total)}, charge date ${first}). ${late ? `${late} ${late === 1 ? 'is' : 'are'} past the charge date and NOT charged. ` : ''}Nothing is charged until someone approves: Admin, Renewals.`;
}
module.exports = { list, stateOf, config, setConfig, tick, approve, reminder, release, approvalId, approvedSet, covered, lookupsOf };
