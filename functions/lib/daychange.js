'use strict';
/* R-059, a family changes a child's training days by itself (owners, Dec 18, 2026; before this it was a request Admin approved).
   - Who can: a child on a monthly plan of a program whose plans are told apart by the number of days (2 days, 3 days, 5 days),
     with the plan running (not on hold, not ending, not past due). Custom plans, semesters, packages and "every N days" plans keep
     the request to Admin.
   - Which days: the program's own days. A day the child does not train yet is offered only while the group has room on that weekday
     (settings/capacity); with no capacity set, every day is open.
   - When: from the 1st of next month. The days already paid this month do not move.
   - Money: nothing is charged by the change. When the number of days changes, the plan's price in Stripe is swapped at once with no
     proration, so the charge on the 1st is already the new price; the plan's own record (days, plan name) and the roster change on the
     1st, in the daily job (tick). Picking the days the child has now takes a waiting change back, price included.
   - Old prices (Antonio, Dec 22, 2026: "if there's any change to the program, they go to the new prices"): a family kept on an older
     price moves to today's price with ANY change, also when only the weekdays change; the sheet says so before it saves. A change
     taken back is no change: the family returns to the very price it had (wasPrice), not to today's.
   One waiting change per plan: dayChanges/<subscription>. */
const S = require('./stripe');
const CAT = require('./catalog');
const CAL = require('./calendar');

const ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const cap3 = (d) => { const x = String(d || '').slice(0, 3).toLowerCase(); return x ? x[0].toUpperCase() + x.slice(1) : ''; };
const clean = (list) => Array.from(new Set((Array.isArray(list) ? list : []).map(cap3).filter((d) => ORDER.includes(d)))).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
const same = (a, b) => a.length === b.length && a.every((d) => b.includes(d));
function next1(today) { const p = CAL.parts(today); const y = p.m === 11 ? p.y + 1 : p.y; const m = p.m === 11 ? 0 : p.m + 1; return `${y}-${String(m + 1).padStart(2, '0')}-01`; }

/* the plans of the program that differ by the number of days: [{ id, days, monthly, label }], or [] when the table is not clean */
function table(prog) {
  if (!prog) return []; const n = (prog.days || []).length;
  const list = (prog.plans || []).filter((x) => !x.legacy && !x.every && Number(x.days) > 0 && Number(x.days) <= n && Number(x.monthly) > 0 && /day/i.test(String(x.label || '') + String(x.sub || ''))).map((x) => ({ id: x.id, days: Number(x.days), monthly: Number(x.monthly), label: x.label }));
  return new Set(list.map((x) => x.days)).size === list.length ? list : [];
}
function why(p, sub) {
  const en = (p && p.enroll) || {}; const prog = en.program ? CAT.program(en.program) : null;
  if (!en.subscription || en.kind !== 'monthly' || !prog || en.plan === 'custom') return 'plan';
  const t = table(prog); if (!t.length || !t.some((x) => x.id === en.plan)) return 'plan';
  if (sub) { if (sub.status !== 'active') return 'status'; if (sub.cancel_at_period_end || sub.cancel_at) return 'ending'; const m = sub.metadata || {}; if (m.hold || sub.pause_collection) return 'hold'; }
  return '';
}
const WHY = { plan: 'This plan is changed with Admin. Send the request and Admin takes care of it.', status: 'The plan has a payment due. Pay it in Billing first.', ending: 'The plan is ending. Ask the front desk to keep it.', hold: 'The plan is on hold. Ask the front desk.' };

/* how many of the group train on each weekday (the child itself left out), and the room per day */
async function room(db, p, deps) {
  const cap = deps && deps.capacityOf ? await deps.capacityOf(db, p.group || (p.enroll || {}).program || '') : null; if (!cap) return { cap: null, load: {} };
  let mates = []; const progId = (p.enroll || {}).program || '-';
  try { mates = (await (p.group ? db.collection('players').where('group', '==', p.group) : db.collection('players').where('enroll.program', '==', progId)).get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})).filter((x) => x.id !== p.id && !['finished', 'away'].includes(String(x.status || 'active'))); } catch (e) { mates = []; }
  const load = {}; for (const x of mates) for (const d of clean((x.enroll || {}).days)) load[d] = (load[d] || 0) + 1;
  return { cap, load };
}
async function waiting(db, subId) { try { const s = await db.doc('dayChanges/' + subId).get(); const d = s.exists ? (s.data() || {}) : null; return d && d.status === 'waiting' ? d : null; } catch (e) { return null; } }

/* what the sheet shows: the days with their room, the price per number of days, what the child has now and what is waiting */
async function options(db, p, today, deps) {
  const en = (p && p.enroll) || {}; const prog = en.program ? CAT.program(en.program) : null; const w0 = why(p, null);
  if (w0) return { can: false, why: WHY[w0] };
  const now = clean(en.days); const t = table(prog); const r = await room(db, p, deps); const wait = await waiting(db, en.subscription);
  const days = clean(prog.days).map((d) => { const left = r.cap ? Math.max(0, r.cap - (r.load[d] || 0)) : null; return { day: d, mine: now.includes(d), left, full: left === 0 && !now.includes(d) && !(wait && (wait.days || []).includes(d)) }; });
  return { can: true, from: next1(today), now: { days: now, monthly: Number((wait && wait.wasMonthly) || en.monthly) || (t.find((x) => x.id === en.plan) || {}).monthly || null }, plans: t.map((x) => ({ days: x.days, monthly: x.monthly, label: x.label })), days, waiting: wait ? { days: wait.days, monthly: wait.monthly, from: wait.from } : null };
}

/* the change itself. deps: { capacityOf, tellFamily(title, text), tellDesk(text), now } */
async function change(stripe, db, who, p, body, today, deps) {
  deps = deps || {}; const en = (p && p.enroll) || {}; const prog = en.program ? CAT.program(en.program) : null;
  const pick = clean(body && body.days); if (!pick.length) throw S.err(400, 'days', 'Pick at least one day.');
  const sub = en.subscription ? await stripe.subscriptions.retrieve(en.subscription) : null;
  const w0 = why(p, sub); if (w0) throw S.err(409, 'not_here', WHY[w0]);
  const open = clean(prog.days); if (pick.some((d) => !open.includes(d))) throw S.err(400, 'days', `${prog.short} trains ${open.join(', ')}.`);
  const t = table(prog); const cur = t.find((x) => x.id === en.plan); const to = t.find((x) => x.days === pick.length);
  if (!to) throw S.err(400, 'count', `${prog.short} has no plan with ${pick.length} day${pick.length === 1 ? '' : 's'} a week. Pick ${t.map((x) => x.days).join(' or ')}.`);
  const now = clean(en.days); const wait = await waiting(db, en.subscription); const short = String(p.name || '').split(' ')[0]; const from = next1(today);
  const item = sub.items && sub.items.data && sub.items.data[0]; if (!item) throw S.err(409, 'not_here', WHY.plan);
  /* the family's own price today: an older one if it was kept on it. While a change waits, the plan already sits on the next price, so the old one is on the record */
  const had = item.price || {}; const ownId = wait ? (wait.wasPrice || '') : (had.id || '');
  const own = Number(wait ? wait.wasMonthly : had.unit_amount ? had.unit_amount / 100 : 0) || cur.monthly;
  const setPrice = (id) => stripe.subscriptions.update(sub.id, { items: [{ id: item.id, price: id }], proration_behavior: 'none' });
  const swap = async (plan) => { const { price } = await S.monthlyPlanPrice(stripe, prog.id, plan.id); if (item.price && item.price.id === price.id) return; await stripe.subscriptions.update(sub.id, { items: [{ id: item.id, price: price.id }], proration_behavior: 'none' }); };
  /* the days the child has now: nothing to change, or a waiting change is taken back */
  if (same(pick, now)) {
    if (!wait) throw S.err(400, 'same', `${short} already trains ${now.join(', ')}.`);
    if (!ownId) await swap(cur); else if (had.id !== ownId) await setPrice(ownId);
    await stripe.subscriptions.update(sub.id, { metadata: { days_next: '', plan_next: '', days_from: '' } });
    await db.doc('dayChanges/' + sub.id).set({ status: 'taken back', backAt: deps.now || Date.now() }, { merge: true });
    if (deps.tellDesk) { try { await deps.tellDesk(`${p.name}: the change of days for ${from} was taken back by the family. Stays ${now.join(', ')}, $${own} a month.`); } catch (e) { /* kept */ } }
    return { ok: true, back: true, days: now, monthly: own };
  }
  if (wait && same(pick, clean(wait.days))) return { ok: true, days: pick, monthly: to.monthly, from: wait.from, was: own };
  const r = await room(db, p, deps);
  const full = pick.filter((d) => !now.includes(d) && r.cap && (r.load[d] || 0) >= r.cap);
  if (full.length) throw S.err(409, 'full', `${full.join(' and ')} ${full.length === 1 ? 'is' : 'are'} full in ${short}'s group. Pick another day.`);
  await swap(to);
  /* the price is swapped first; if the record of the change cannot be written, the price goes back, so a price never changes alone */
  try {
  await stripe.subscriptions.update(sub.id, { metadata: { days_next: pick.join(','), plan_next: to.id, days_from: from } });
  await db.doc('dayChanges/' + sub.id).set({ status: 'waiting', subscription: sub.id, player: p.id, name: p.name || '', email: String(who.email || '').toLowerCase(), program: prog.id, was: now, wasPlan: cur.id, wasMonthly: own, wasPrice: ownId, days: pick, plan: to.id, planLabel: to.label, monthly: to.monthly, from, at: deps.now || Date.now() });
  } catch (e) { try { if (had.id) await setPrice(had.id); } catch (e2) { /* told below */ } throw S.err(502, 'not_saved', 'That did not save. Nothing changed. Try again in a minute.'); }
  const money = to.monthly === own ? `The price stays $${own} a month.` : `The price goes from $${own} to $${to.monthly} a month, first charged on ${CAL.nice ? CAL.nice(from) : from}.`;
  if (deps.tellFamily) { try { await deps.tellFamily(`${short}: new training days from ${from.slice(5).replace('-', '/')}`, `${short} trains ${pick.join(', ')} from ${from} (now ${now.join(', ')}). ${money} Nothing is charged today. To take it back, open Change my plan and pick the old days before ${from}.`); } catch (e) { /* kept */ } }
  if (deps.tellDesk) { try { await deps.tellDesk(`${p.name} (${prog.short}): the family changed the training days from ${from}: ${now.join(', ')} to ${pick.join(', ')}. ${money}`); } catch (e) { /* kept */ } }
  return { ok: true, days: pick, monthly: to.monthly, from, was: own };
}

/* the daily job: on its day a waiting change becomes the plan. The price was swapped when the family asked. */
async function tick(stripe, db, today, log) {
  const out = { done: 0, errors: 0 }; let docs = [];
  try { docs = (await db.collection('dayChanges').where('status', '==', 'waiting').get()).docs; } catch (e) { return out; }
  for (const d of docs) {
    const x = d.data() || {}; if (!x.from || x.from > today) continue;
    try {
      await stripe.subscriptions.update(d.id, { metadata: { days: (x.days || []).join(','), plan: x.plan, plan_label: x.planLabel || '', days_next: '', plan_next: '', days_from: '' } });
      const snap = await db.collection('players').where('enroll.subscription', '==', d.id).get();
      for (const pl of snap.docs) await pl.ref.set({ enroll: { days: x.days, plan: x.plan, planLabel: x.planLabel || '', monthly: x.monthly } }, { merge: true });
      await d.ref.set({ status: 'done', doneAt: Date.now() }, { merge: true }); out.done++;
    } catch (e) { out.errors++; if (log) log('day change failed', { subscription: d.id, error: String(e && e.message) }); }
  }
  return out;
}
module.exports = { options, change, tick, table, next1 };
