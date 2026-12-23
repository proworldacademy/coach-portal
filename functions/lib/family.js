/* The family portal's engine side: what a parent may see and do, and nothing else.
   A parent signs in on /family with Google or an e-mailed link; the engine verifies the token and matches the e-mail to
   the families it knows — the parent e-mail under players/<id>/private/contact (written by the enrollment engine, the
   Monday sync or the front desk) and the Stripe customers with that e-mail (every plan and purchase). Everything the page
   shows comes from here, through the admin SDK; the database rules never open a family's data to the browser.
   What a family gets: their players (group, coach, plan, days, status, what happens on the 1st), this month's attendance
   from the posted lists, their purchases, the reports the coaches marked as sent, the open invoices and a link to their
   Stripe account page — and a way to ask the front desk for a court, a private or anything else. */
'use strict';
const admin = require('firebase-admin');
const CAL = require('./calendar');
const CAT = require('./catalog');
const S = require('./stripe');
const ROSTER = require('./roster');
const NOTIFY = require('./notify');
const ADMIN = require('./admin');
const FEED = require('./feed');

if (!require('firebase-admin/app').getApps().length) require('firebase-admin/app').initializeApp();

const KEEP_REPORTS = 12;
const REQUEST_KINDS = { court: 'Court reservation', private: 'Private lesson', change: 'Plan change', message: 'Message',
  // the client home (Nov 17, 2026): a parent says a player cannot make a session, asks for a make-up day, or writes to the coach
  absence: 'Cannot make a session', makeup: 'Make-up day', coach: 'Message for the coach',
  admin: 'Registration and billing', invoice: 'Invoice',
  custom: 'Customized program',
  // the plan (Dec 17, 2026, brief 2G): one Request button, one Admin inbox, a status the parent can follow
  pause: 'Pause the plan', cancel: 'Cancel the plan', days: 'Change training days', program: 'Change program or plan' };   // owner, Dec 16, 2026: a button to ask to meet a coach about a program built around the player

/* ── who is asking ── */
async function requireFamily(req, opts) {
  opts = opts || {};
  const h = String(req.headers.authorization || '');
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) throw S.err(401, 'signin', 'Sign in first.');
  let decoded;
  try { decoded = opts.verify ? await opts.verify(token) : await require('./token').verify(token); } catch (e) { throw S.err(401, 'token', 'Your sign-in has expired — sign in again.'); }
  const email = String(decoded.email || '').trim().toLowerCase();
  if (!email) throw S.err(403, 'email', 'This sign-in has no e-mail address on it.');
  if (decoded.email_verified !== true) throw S.err(403, 'verified', 'Please use Google or the e-mailed link to sign in, so we know the address is yours.');
  return { uid: decoded.uid, email, name: decoded.name || '', provider: decoded.firebase && decoded.firebase.sign_in_provider || '' };
}

/* ── the family's players: by the parent e-mail on the roster (the cached roster feed — no index to maintain, a minute
   old at most, refreshed when it finds nobody), then by the Stripe customers with that e-mail ── */
/* Which players carry this parent e-mail (Dec 18, 2026, speed). The roster list reads every player and every contact card (a few
   thousand reads) and is kept one minute, so most first loads of Home paid for the whole read, and an e-mail with no player on the
   roster (a new profile, a second parent) paid for it twice, every time: App Testing measured 8 seconds on a warm server.
   Now the e-mail → players map is kept ten minutes, and an e-mail that is not in it makes the map be read again only when the map
   is older than two minutes. A child enrolled in the app is found through the payment account at once, as before; a child added to
   the roster by hand or by an import shows in the parent's app within ten minutes (it was one). */
const PARENT_KEEP_MS = 10 * 60 * 1000, PARENT_MISS_MS = 2 * 60 * 1000, PARENT_OLD_MS = 60 * 60 * 1000;
let parentIx = { at: 0, map: null, db: null }; let parentBusy = null;
/* Dec 18, later: App Testing measured the first load after the ten minutes at 7.2 s (the re-read) and the next ones at 1.4 and 2.1 s.
   Nobody waits for the re-read any more: a map up to an hour old answers at once and the fresh one is read meanwhile, for the next
   load. Only a server that has no map at all (just started) waits once. */
async function idsByParent(db, email, now) {
  now = now || Date.now();
  const build = (fresh) => { if (parentBusy) return parentBusy; const at = now; parentBusy = (async () => { try { const feed = await FEED.roster(db, fresh ? { fresh: true } : undefined); const map = new Map(); for (const p of feed.players || []) { const e = String((p.parent && p.parent.email) || '').trim().toLowerCase(); if (!e) continue; if (!map.has(e)) map.set(e, []); map.get(e).push(p.id); } parentIx = { at, map, db }; } finally { parentBusy = null; } })(); return parentBusy; };
  const age = now - parentIx.at;
  if (!parentIx.map || parentIx.db !== db || age > PARENT_OLD_MS) await build(false);                                  // nothing usable: wait once
  else if (age > PARENT_KEEP_MS || (!parentIx.map.has(email) && age > PARENT_MISS_MS)) build(age <= PARENT_KEEP_MS).catch(() => {});   // answer now, refresh for the next load
  return parentIx.map.get(email) || [];
}
function forgetParents() { parentIx = { at: 0, map: null, db: null }; parentBusy = null; }
async function findPlayers(db, stripe, email) {
  const ids = new Set();
  const customers = [];
  try {
    for (const id of await idsByParent(db, email)) ids.add(id);
  } catch (e) { /* the Stripe route below still finds enrolled families */ }
  /* Another parent the family added in its account (Nov 19, 2026): familyLogins/<e-mail> = { players: [...] }, written by the
     engine only. That e-mail signs in and sees the same players, and the bills kept under the family's main e-mail. */
  const billEmails = new Set([email]);
  try {
    const l = await db.doc('familyLogins/' + email).get(); const lp = l.exists ? ((l.data() || {}).players || []) : [];
    for (const id of lp) { ids.add(id); try { const c = await db.doc(`players/${id}/private/contact`).get(); const m = String((c.exists && (c.data() || {}).email) || '').trim().toLowerCase(); if (m) billEmails.add(m); } catch (e) { /* no contact */ } }
  } catch (e) { /* no added sign-ins */ }
  if (stripe && stripe.customers && stripe.customers.list) {
    try {
      for (const em of billEmails) for await (const c of stripe.customers.list({ email: em, limit: 20 })) {
        customers.push({ id: c.id, name: c.name || '', email: c.email || '', phone: c.phone || '', hasCard: !!(c.invoice_settings && c.invoice_settings.default_payment_method) });
        try { for (const d of (await db.collection('enrollments').where('customer', '==', c.id).get()).docs) { const l = d.data() || {}; if (l.player) ids.add(l.player); } } catch (e) { /* no ledger */ }
      }
    } catch (e) { /* Stripe down: the roster match is enough to show the players */ }
  }
  const players = [];
  for (const id of ids) {
    const snap = await db.doc('players/' + id).get();
    if (snap.exists) players.push(Object.assign({ id }, snap.data()));
  }
  players.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  return { players, customers };
}

/* ── this month's attendance from the posted lists ── */
function monthRange(today) {
  const p = CAL.parts(today);
  const from = `${p.y}-${String(p.m + 1).padStart(2, '0')}-01`;
  const to = `${p.y}-${String(p.m + 1).padStart(2, '0')}-31`;
  return { from, to, label: `${CAL.MONTHS[p.m]} ${p.y}` };
}
async function attendance(db, players, today) {
  const r = monthRange(today);
  let sheets = [];
  try { sheets = (await db.collection('sheets').where('date', '>=', r.from).where('date', '<=', r.to).get()).docs.map((d) => d.data() || {}); } catch (e) { sheets = []; }
  const byPlayer = {};
  for (const p of players) byPlayer[p.id] = { month: r.label, from: r.from, to: r.to, days: [], present: 0, missed: 0 };
  for (const s of sheets) {
    if (!s.posted || !s.courts) continue;
    const noshow = new Set((s.recon && Array.isArray(s.recon.noshow)) ? s.recon.noshow : []);
    for (const p of players) {
      let present = false;
      for (const court of Object.keys(s.courts)) for (const e of (s.courts[court] || [])) if (e && e.pid === p.id && e.present) present = true;
      if (present) { byPlayer[p.id].days.push({ date: s.date, session: s.sid || '', present: true }); byPlayer[p.id].present++; }
      else if (noshow.has(p.id)) { byPlayer[p.id].days.push({ date: s.date, session: s.sid || '', present: false }); byPlayer[p.id].missed++; }
    }
  }
  /* The coach's marks from the phone roster (Plan R-014 and R-017, Dec 17, 2026) count the same way, for a day the Admin page has not
     posted for that player: Present and Late are attended; Absent is a missed session, unless the family had said "Not coming"
     (that day already has its own rule). A list posted on the Admin page wins over a coach's mark. One line per player and day. */
  let marks = []; try { marks = (await db.collection('coachMarks').where('date', '>=', r.from).where('date', '<=', r.to).get()).docs.map((d) => d.data() || {}); } catch (e) { marks = []; }
  for (const m of marks) {
    const b = byPlayer[m.player]; if (!b || !m.date || b.days.some((d) => d.date === m.date)) continue;
    if (m.mark === 'present' || m.mark === 'late') { b.days.push({ date: m.date, session: m.key || '', present: true, by: 'coach' }); b.present++; }
    else if (m.mark === 'absent' && m.away !== true) { b.days.push({ date: m.date, session: m.key || '', present: false, by: 'coach' }); b.missed++; }
  }
  for (const id of Object.keys(byPlayer)) byPlayer[id].days.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return byPlayer;
}

/* ── the reports the coaches sent: final, marked "sent to parents" ── */
const TITLES = { report3m: '3-Month Report', quarterly_hp: 'Quarterly Player Assessment', quarterly: 'Quarterly Player Assessment', quarterly_u: 'Under 12 Player Assessment', quarterly_u12: 'Under 12 Player Assessment', progress_u10: 'Under 10 Player Progress Update', monthly: 'Monthly Player Report', camp_snapshot: 'Camp Week Snapshot', camp_performance: 'Camp Performance Report', u10: 'Under 10 Player Progress Update' };
// the 3-month report (Nov 2026) leads with the goals, then how to get there per pillar; the older forms keep their own fields
const NOTE_FIELDS = [
  ['goals', 'The goals for the next 3 months', ['r_goals']],
  ['strengths', 'Key strengths', ['p_strengths', 'ob_strengths']],
  ['tennis', 'Tennis', ['r_tennis', 'tennis_overall', 'mo_tennis']],
  ['fitness', 'Fitness', ['r_fitness', 'fitness_overall', 'mo_fitness']],
  ['mental', 'Mental performance', ['r_mental', 'mental_overall', 'mo_mental']],
  ['competition', 'Competition', ['r_comp', 'mo_comp']],
  ['next', 'What comes next', ['next_focus', 'wk_next', 'cp_next']],
  ['parents', 'A note from your coach', ['s_parents']]
];
const FOCUS_FIELDS = ['tk_f1', 'tk_f2', 'tk_f3', 'wk_f1', 'wk_f2', 'wk_f3'];
const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
function firstName(s) { return String(s || '').trim().split(/\s+/)[0] || ''; }
function reportOf(a, v) {
  v = v || {};
  const scores = {}; for (const [k, f] of [['tennis', 'sc_tennis'], ['fitness', 'sc_fitness'], ['mental', 'sc_mental'], ['overall', 'sc_overall']]) if (has(v[f])) scores[k] = v[f];
  const notes = []; for (const [id, label, fields] of NOTE_FIELDS) { const f = fields.find((x) => has(v[x])); if (f) notes.push({ id, label, text: String(v[f]).trim() }); }
  const focus = FOCUS_FIELDS.filter((f) => has(v[f])).map((f) => String(v[f]).trim());
  return { id: a.id, type: a.type || '', title: TITLES[a.type] || 'Player report', period: a.period || '', date: a.evalDate || '', sentAt: a.sent || null, coach: firstName(a.coach), scores, focus, notes };
}
async function reports(db, pid) {
  let docs = [];
  try { docs = (await db.collection('assessments').where('playerId', '==', pid).get()).docs; } catch (e) { docs = []; }
  const out = [];
  for (const d of docs) {
    const a = Object.assign({ id: d.id }, d.data() || {});
    if (a.status !== 'final' || a.sentToParents !== true) continue;
    let v = {};
    try { const b = await db.doc(`assessments/${d.id}/body/values`).get(); v = b.exists ? ((b.data() || {}).v || {}) : {}; } catch (e) { v = {}; }
    out.push(reportOf(a, v));
  }
  out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return out.slice(0, KEEP_REPORTS);
}

/* ── billing: every plan and open invoice of the family's Stripe customers ── */
async function billing(stripe, customers, today) {
  const subscriptions = []; const openInvoices = []; const SUBS = {}; const OPEN = {}; const paid = [];
  if (!stripe) return { customers, subscriptions, openInvoices };
  /* Nov 22, 2026 (speed): the plans, the open invoices and the paid ones are asked for at the same time, per customer; the order of the answer is unchanged */
  await Promise.all(customers.map(async (c) => { const subscriptions = []; const openInvoices = []; SUBS[c.id] = subscriptions; OPEN[c.id] = openInvoices; await Promise.all([(async () => {
    try {
      for await (const sub of stripe.subscriptions.list({ customer: c.id, status: 'all', limit: 20, expand: ['data.items.data.price', 'data.latest_invoice'] })) {
        if (sub.status === 'canceled' && sub.canceled_at && Date.now() / 1000 - sub.canceled_at > 120 * 86400) continue;
        const { program, plan, price: ownPrice } = ADMIN.planOf(sub); const m = sub.metadata || {}; const own = plan ? ((ownPrice && ownPrice.unit_amount) || plan.monthly * 100) : 0;
        const end = S.periodEnd(sub); const nextDate = end ? CAL.dateOfUnixET(end) : null;
        const nextCents = plan && nextDate && sub.status !== 'canceled' && !sub.cancel_at_period_end ? (plan.every ? own : CAL.firstChargeCents(own, nextDate, m.start)) : null;
        const li = sub.latest_invoice && typeof sub.latest_invoice === 'object' ? sub.latest_invoice : null;
        subscriptions.push({ id: sub.id, customer: c.id, player: m.player || '', program: program ? program.short : (m.program || ''), plan: plan ? plan.label : (m.plan_label || ''), days: String(m.days || '').split(',').filter(Boolean), monthly: plan ? plan.monthly : null, cycle: plan ? CAT.cycleWord(plan) : 'a month', status: sub.status, hold: m.hold === 'true', cancelAtPeriodEnd: !!sub.cancel_at_period_end, paused: !!sub.pause_collection, start: m.start || CAL.dateOfUnixET(sub.created), next: nextDate ? { date: nextDate, cents: nextCents } : null, latestInvoice: li ? { status: li.status, amountDue: li.amount_due, url: li.hosted_invoice_url || null, created: CAL.dateOfUnixET(li.created) } : null });
      }
    } catch (e) { /* a customer with no plans */ } })(), (async () => {
    try {
      for await (const inv of stripe.invoices.list({ customer: c.id, status: 'open', limit: 20 })) openInvoices.push({ id: inv.id, customer: c.id, created: CAL.dateOfUnixET(inv.created), amountDue: inv.amount_due, description: inv.description || (inv.lines && inv.lines.data && inv.lines.data[0] && inv.lines.data[0].description) || 'Invoice', url: inv.hosted_invoice_url || null, kind: (inv.metadata || {}).kind || (S.invoiceSubscription(inv) ? 'tuition' : 'one-off'), subscription: S.invoiceSubscription(inv) || '', player: String((inv.metadata || {}).player || '') });
    } catch (e) { /* no invoices */ } })(), paidOf(c)]); }));
  customers.forEach((c) => { subscriptions.push(...(SUBS[c.id] || [])); openInvoices.push(...(OPEN[c.id] || [])); });
  /* Dec 19, 2026 (App Testing, row 331): an unpaid invoice names its player, from the plan it belongs to, so Home and Billing can say whose it is */
  { const bySub = {}; subscriptions.forEach((x) => { bySub[x.id] = x; }); openInvoices.forEach((i) => { const sb = i.subscription && bySub[i.subscription]; if (sb) { if (!i.player) i.player = sb.player || ''; sb.unpaid = (sb.unpaid || 0) + (i.amountDue || 0); } }); }
  /* the last invoices paid (Nov 19, 2026): parents ask for one for a scholarship or their accountant; Stripe keeps the PDF */
  async function paidOf(c) { try { let n = 0; for await (const inv of stripe.invoices.list({ customer: c.id, status: 'paid', limit: 12 })) { if (n++ >= 12) break; paid.push({ id: inv.id, date: CAL.dateOfUnixET(inv.created), cents: inv.amount_paid, description: inv.description || (inv.lines && inv.lines.data && inv.lines.data[0] && inv.lines.data[0].description) || 'Invoice', pdf: inv.invoice_pdf || inv.hosted_invoice_url || '' }); } } catch (e) { /* none */ } }
  paid.sort((a, b) => CAL.cmp(b.date, a.date));
  return { customers: customers.map((c) => ({ id: c.id, name: c.name, email: c.email, hasCard: !!c.hasCard })), subscriptions, openInvoices, paidInvoices: paid.slice(0, 12) };
}

/* ── the schedule (Nov 17, 2026 — Antonio: "my daughter is not going to come in for 2 weeks: I can put that on the schedule,
   mark her absent for those 2 weeks, and add a make-up on that calendar as well") ──
   familyDays/<player>_<date> = { player, playerName, date, kind: 'away' | 'makeup', email, at } — one document a day, written here
   only. The attendance board reads them: an away player is not expected that day (so no no-show), a make-up player is.
   A family may take as many make-up days as the days it gave notice for (from a month back) plus the days missed this month. */
const DOW3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const AHEAD = 90; const BACK = 31; const MAX_RANGE = 62;
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const dowOf = (d) => DOW3[CAL.dow(d)];
const cap3 = (d) => { const x = String(d || '').slice(0, 3).toLowerCase(); return x ? x[0].toUpperCase() + x.slice(1) : ''; };
function trainDays(p) { const en = p.enroll || {}; return (Array.isArray(en.days) ? en.days : []).map(cap3).filter((d) => DOW3.includes(d)); }
function openDays(p) { const en = p.enroll || {}; const prog = en.program ? CAT.program(en.program) : null; const d = prog && Array.isArray(prog.days) ? prog.days.map(cap3).filter((x) => DOW3.includes(x)) : []; return d.length ? d : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']; }
/* Dec 21, 2026 (Lorenzo, Fix Log row 461): a Saturday is a training day for a program that runs on Saturdays, except in a school break,
   outside the term or on a closed day. Before, no Saturday counted as open (so a Saturday could not be marked or made up) and a
   Saturday inside a break was still lit on the family's calendar. Every use below also asks whether the program runs that weekday. */
const isOpen = (d) => { try { if (CAL.dow(d) === 6) return CAL.inTerm(d) && !CAL.inBreak(d) && !((CAL.RULES.closed_days || []).includes(d)); return CAL.isTrainingDay(d); } catch (e) { return true; } };
/* By the session (Nov 18, 2026 — management: "people that have the flex sessions should have the calendar open, and mark which
   sessions they are attending… the 7:45, the 9:45, the afterschool"). The sessions a player of each group can pick; the ids are
   the attendance board's own (backend SESSIONS), so a booked player is expected in that session and nowhere else. */
const SESSION_MENU = {
  ft: [{ id: 'ft1', time: '7:45 AM', label: 'Morning 1' }, { id: 'ft2', time: '9:30 AM', label: 'Morning 2' }, { id: 'pm2', time: '2:00 PM', label: 'Afternoon' }, { id: 'as', time: '4:00 PM', label: 'Afterschool' }],
  tour: [{ id: 'ft1', time: '7:45 AM', label: 'Morning 1' }, { id: 'ft2', time: '9:30 AM', label: 'Morning 2' }, { id: 'pm2', time: '2:00 PM', label: 'Afternoon' }, { id: 'as', time: '4:00 PM', label: 'Afterschool' }],
  as: [{ id: 'as', time: '4:00 PM', label: 'Afterschool' }],
  u10: [{ id: 'u10', time: '4:30 PM', label: '10 & Under' }],
  tester: [{ id: 'tst', time: '4:00 PM', label: 'Tester' }]                         // the staff test program: a Tester package books this one session
};
const isFlex = (p) => { const en = p.enroll || {}; return !!(en.pbp && en.pbp.bySession) || en.kind === 'pack'; };
const menuOf = (p) => (isFlex(p) ? (SESSION_MENU[p.group] || ((p.enroll || {}).program === 'tester' ? SESSION_MENU.tester : [])) : []);
/* Brief 2E (Dec 17, 2026): a package of sessions. "7 of 10 left, expires DATE": a package is good for 90 days from the day it was
   bought (Q32). A session booked is held from the package; taken off by 6 PM the day before it goes back; taken off later, or not
   attended, it is used. Older packages are used first. */
const PACK_DAYS = 90;
async function packOf(db, p, today) {
  /* a package bought for a child who also has a plan (an add-on, Dec 17, 2026) counts too: the sessions left show on the child's card */
  const en = p.enroll || {};
  const packs = (Array.isArray(p.purchases) ? p.purchases : []).filter((x) => x && x.kind === 'pack' && Number(x.sessions) > 0).sort((a, b) => (a.at || 0) - (b.at || 0));
  if (!packs.length) return null;
  let docs = []; try { docs = (await db.collection('familyDays').where('player', '==', p.id).get()).docs.map((d) => d.data() || {}); } catch (e) { docs = []; }
  let used = docs.filter((d) => d.kind === 'book' || d.kind === 'bookx').reduce((n, d) => n + (Array.isArray(d.sessions) ? d.sessions.length : 0), 0)
    + docs.filter((d) => (d.kind === 'makeup' || d.kind === 'makeupx') && d.pack === true).length;   // an extra session a child on a plan took from the package
  /* a walk-in the coach added as "Package session" (R-015, Dec 17, 2026; collection coachWalkins, Coaches and Admin lane) takes one
     session from the package too. A day the family had already booked from the package is not counted twice. */
  try {
    const booked = new Set(docs.filter((d) => d.kind === 'book' || ((d.kind === 'makeup') && d.pack === true)).map((d) => d.date));
    const walk = (await db.collection('coachWalkins').where('pid', '==', p.id).get()).docs.map((d) => d.data() || {});
    used += walk.filter((w) => w.billing === 'package' && w.status !== 'declined' && !booked.has(w.date)).length;
  } catch (e) { /* the count stays what the family booked */ }
  const usedAll = used; let left = 0, of = 0, expires = '';
  for (const k of packs) {
    const exp = CAL.addDays(CAL.dateOfUnixET(Math.floor((k.at || 0) / 1000)), PACK_DAYS); const n = Number(k.sessions);
    const take = Math.min(n, used); used -= take;
    if (exp < today) continue;                                                       // an expired package: what was not used is gone
    of += n; left += n - take; if (!expires && n - take > 0) expires = exp;
  }
  return { left, of, used: usedAll, expires, program: en.kind === 'pack' ? (en.program || '') : (packs[packs.length - 1].program || en.program || ''), addOn: en.kind !== 'pack' };
}
/* Brief 2F (Dec 17, 2026), "Book my week": a by-the-session player books next week in one go, until Sunday 6 PM. After that the week
   is booked a day at a time on the calendar. A reminder goes out on Saturday to the families who have not booked. */
const WEEK_CUTOFF_HOUR = 18;
function weekOf(today, hour) {
  let mon = CAL.addDays(today, 1); while (dowOf(mon) !== 'Mon') mon = CAL.addDays(mon, 1);
  const sun = CAL.addDays(mon, -1);
  return { monday: mon, open: today < sun || (today === sun && hour < WEEK_CUTOFF_HOUR), days: [0, 1, 2, 3, 4, 5].map((i) => CAL.addDays(mon, i)) };
}
const weekDays = (p, w) => w.days.filter((d) => openDays(p).includes(dowOf(d)) && isOpen(d));
/* Dec 19, 2026 (App Testing, row 331): when next week is closed for this player (the winter break, a week with no session of theirs), "Book my
   week" books the first week that has sessions instead of disappearing: on Dec 19 that is the week of Jan 4. Looks up to five weeks ahead. */
function weekFor(p, today, hour) {
  let w = weekOf(today, hour); if (weekDays(p, w).length) return w;
  for (let i = 1; i <= 5; i++) { const mon = CAL.addDays(w.monday, 7); w = { monday: mon, open: true, days: [0, 1, 2, 3, 4, 5].map((k) => CAL.addDays(mon, k)) }; if (weekDays(p, w).length) return w; }
  return weekOf(today, hour);
}
async function weekReminders(db, today, tell, o) {
  o = o || {}; today = today || CAL.todayET(); const out = { checked: 0, told: [] };
  if (!o.force && dowOf(today) !== 'Sat') return out;
  const w = weekOf(today, 0);
  let feed = { players: [] }; try { feed = await require('./feed').roster(db); } catch (e) { feed = { players: [] }; }
  const mail = new Map((feed.players || []).map((x) => [x.id, String((x.parent && x.parent.email) || '').trim().toLowerCase()]));
  const snap = await db.collection('players').get();
  for (const d of snap.docs) {
    const p = Object.assign({ id: d.id }, d.data() || {}); if (p.status !== 'active' || !menuOf(p).length) continue;
    if (o.only && !o.only.includes(p.id)) continue; if (!weekDays(p, w).length) continue; out.checked++;
    const have = await daysOf(db, p.id, today); if (have.some((x) => x.kind === 'book' && x.date >= w.monday && x.date <= w.days[5])) continue;
    const key = `familyCredits/_week_${p.id}_${w.monday}`; if (!o.force && (await db.doc(key).get()).exists) continue;
    const short = ROSTER.shortName(p.name); const email = (o.emailOf && o.emailOf(p.id)) || mail.get(p.id) || '';
    await tellOne({ tell }, email, `Book ${short}'s sessions for next week`, `Book ${short}'s sessions for the week of ${sayDay(w.monday)}. Open the app and tap Book my week. It closes on Sunday at 6 PM.`, 'week-' + p.id);
    await db.doc(key).set({ at: Date.now(), week: w.monday, kind: 'reminder' }); out.told.push({ player: p.id, email: !!email });
  }
  return out;
}
async function daysOf(db, pid, today) {
  let docs = [];
  try { docs = (await db.collection('familyDays').where('player', '==', pid).get()).docs.map((d) => d.data() || {}); } catch (e) { docs = []; }
  const from = CAL.addDays(today, -BACK);
  return docs.filter((d) => isDate(d.date) && d.date >= from && (d.kind === 'away' || d.kind === 'makeup' || d.kind === 'makeupx' || d.kind === 'book')).map((d) => Object.assign({ date: d.date, kind: d.kind }, d.kind === 'away' && d.late ? { late: true } : {}, (d.kind === 'makeup' || d.kind === 'makeupx') && isDate(d.for) ? { for: d.for } : {}, (d.kind === 'makeup' || d.kind === 'makeupx') && d.pack === true ? { pack: true } : {}, d.kind === 'book' ? { sessions: Array.isArray(d.sessions) ? d.sessions : [] } : {})).sort((a, b) => CAL.cmp(a.date, b.date));
}
/* The make-up rule (Nov 19, 2026, management): a session missed is made up in the same month. A day away in November is used on
   another day in November, or it waits on the account until the month ends; it does not roll into December. An exception (a
   week of illness) is decided by the admin team, case by case, not here. `month` is 'YYYY-MM'; the days missed without notice
   (`missed`) are this month's and count only for the current month. */
/* The cut-off (Antonio, Dec 15, 2026): a session canceled online by 6 PM the day before becomes a credit, to make up in the same
   month only. Canceled later, or not at all, it is a missed session with no credit. The hour and whether a no-show earns a credit
   live in backend/billing-rules.json under "makeup", so they change in one place. */
const MAKEUP = Object.assign({ cancel_by_hour: 18, no_show_credit: false }, (CAL.RULES && CAL.RULES.makeup) || {});
const hourET = (ms) => { const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date(ms == null ? Date.now() : ms)); const g = (t) => Number((parts.find((x) => x.type === t) || {}).value || 0); return (g('hour') % 24) + g('minute') / 60; };
/* is it still in time to cancel the session of `date` and keep the credit? */
/* Owners, Dec 20, 2026: a session is cancelled ANY time and the make-up is kept, to use in the same month (rule "cancel_any_time").
   The 6 PM of the day before is now the hour until which a family BOOKS a make-up by itself; after it the make-up is a request that the
   program's director decides, Admin if there is no director (inTimeToBook below). */
function inTimeToCancel(date, today, hour) { if (MAKEUP.cancel_any_time) return date >= today; const eve = CAL.addDays(date, -1); return today < eve || (today === eve && hour < MAKEUP.cancel_by_hour); }
function inTimeToBook(date, today, hour) { const h = MAKEUP.book_by_hour != null ? MAKEUP.book_by_hour : MAKEUP.cancel_by_hour; const eve = CAL.addDays(date, -1); return today < eve || (today === eve && hour < h); }
/* the first day a session can still be canceled with a credit, so the app can say what a cancel does BEFORE the tap (F-78, R-018, Dec 16, 2026) */
function creditFrom(today, hour) { if (MAKEUP.cancel_any_time) return today; return CAL.addDays(today, hour < MAKEUP.cancel_by_hour ? 1 : 2); }
const cutoffBook = () => { const h = MAKEUP.book_by_hour != null ? MAKEUP.book_by_hour : MAKEUP.cancel_by_hour; return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'} the day before`; };
const cutoffWords = () => { if (MAKEUP.cancel_any_time) return 'the start of the session'; const h = MAKEUP.cancel_by_hour; return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'} the day before`; };
/* Five days a week (Antonio, Dec 16, 2026): a player who trains every day the program runs has no make-up day. It is like school: a day
   missed is a day missed. There is no free day to place one on, so no credit is counted and none is offered. */
function everyDay(p) { const t = trainDays(p); return !isFlex(p) && t.length > 0 && openDays(p).every((d) => t.includes(d)); }
function makeupsLeft(days, missed, month) {
  const inM = (d) => !month || String(d.date).slice(0, 7) === month;
  return Math.max(0, days.filter((d) => ((d.kind === 'away' && !d.late) || d.kind === 'credit') && inM(d)).length + (MAKEUP.no_show_credit ? (missed || 0) : 0) - days.filter((d) => (d.kind === 'makeup' || d.kind === 'makeupx') && !d.pack && inM(d)).length);   // an extra session from a package is not a make-up: it uses no credit
}
/* Month by month (Nov 22, 2026: "I marked her absent on December 3 and there is no way to add the make-up"): a day away next month
   gives a make-up for next month, and the family can place it as soon as the day is marked away. This month plus the months ahead
   that have one: { 'YYYY-MM': { left, until } }. */
/* The breaks ahead, by name, with the camp that runs in them (Nov 23, 2026: "how does a parent know that it is Thanksgiving? That
   week should be marked"). */
function breaksAhead(today) {
  const out = []; const seen = new Set(); let camps = []; try { camps = require('./catalog').campsComing(today); } catch (e) { camps = []; }
  let { y, m } = CAL.parts(today);
  for (let i = 0; i < 5; i++) { CAL.breaksIn(y, m).forEach((b) => { if (seen.has(b.from) || b.to < today) return; seen.add(b.from); const c = camps.find((x) => x.from <= b.to && x.to >= b.from); out.push({ from: b.from, to: b.to, label: b.label, off: Array.isArray(b.prorated_in) && b.prorated_in.length ? CAL.MONTHS_LONG[b.prorated_in[0] - 1] : '', camp: c ? { title: c.title, id: c.ids[0] } : null }); /* off: the month whose price this break is taken out of (owner, Dec 20, 2026) */ }); m++; if (m > 11) { m = 0; y++; } }
  return out;
}
function makeupMonths(days, missed, today) {
  const out = {}; const now = today.slice(0, 7); const months = new Set([now]); (days || []).forEach((d) => { if ((d.kind === 'away' || d.kind === 'credit') && String(d.date).slice(0, 7) >= now) months.add(String(d.date).slice(0, 7)); });
  for (const m of months) { const left = makeupsLeft(days, m === now ? missed : 0, m); if (!left && m !== now) continue; const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7)); out[m] = { left, until: CAL.addDays(`${mo === 12 ? y + 1 : y}-${String(mo === 12 ? 1 : mo + 1).padStart(2, '0')}-01`, -1) }; }
  return out;
}
const REASONS = { sick: 'Sick', travel: 'Travel', school: 'School', other: 'Other' };
const monthEnd = (m) => { const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7)); return CAL.addDays(`${mo === 12 ? y + 1 : y}-${String(mo === 12 ? 1 : mo + 1).padStart(2, '0')}-01`, -1); };
const sayDay = (d) => { const p = CAL.parts(d); return `${CAL.MONTHS[p.m].slice(0, 3)} ${p.d}`; };
/* The director of the player's group hears it at once (Nov 17, 2026 — Antonio: "the moment I hit 'she cannot make it', a notification
   goes to the director of the group"): a line from ProWorld in the director's Locker Room, with the push that goes with it. The
   group's director is groups/<id>.director (a name, or several); a group with none on file tells every director. No family
   contact details in the line. */
/* Who directs which group, as management gave it on Nov 17, 2026. Campers: nobody yet (they have their own groups). A group not listed here tells every director. */
const GROUP_DIRECTORS = { ft: ['Tonio', 'Nico'], as: ['Nico', 'Kamryn'], u10: ['Kamryn'], tour: ['Nico', 'Tonio'], camp: [] };
async function tellDirector(db, p, text) {
  try {
    const CONTACTS = require('./contacts'); const TEAM = require('./team');
    let g = {}; try { const x = await db.doc('groups/' + (p.group || '-')).get(); g = x.exists ? (x.data() || {}) : {}; } catch (e) { g = {}; }
    const staff = await CONTACTS.staffIndex(db); const to = new Set();
    // groups/<id>.directors: the directors' sign-ins set on the Coach Board (Nov 18, 2026); groups/<id>.notify is the older hand-set list; otherwise GROUP_DIRECTORS below. (`director` on the group is only the label the portal shows.)
    const set = Array.isArray(g.directors) && g.directors.length ? g.directors : (Array.isArray(g.notify) ? g.notify : null);
    const listed = !!set; (set || []).forEach((e) => { e = String(e || '').toLowerCase(); if (e.includes('@')) to.add(e); });
    if (!listed) (GROUP_DIRECTORS[p.group] || []).forEach((n) => { const st = CONTACTS.staffFor(staff, n); if (st && st.email) to.add(st.email); });
    const known = listed || Object.prototype.hasOwnProperty.call(GROUP_DIRECTORS, p.group || '');
    if (!to.size && !known) { const all = await db.collection('staff').get(); all.docs.forEach((d) => { const x = d.data() || {}; if (x.active !== false && String(x.role || '').toLowerCase() === 'director') to.add(d.id.toLowerCase()); }); }
    for (const e of to) await TEAM.direct(db, e, text);
    return [...to];
  } catch (e) { console.error('family tellDirector error', e.message); return []; }
}
/* Credits the academy gives (Dec 17, 2026, brief 2C and 2D): a rain call, or Admin by hand with a reason. Kept apart from the family's own
   day marks (familyCredits/<player>_<date>_<source>), so the attendance board is not touched. A credit belongs to the month of its date
   and follows the same-month rule. A player who trains every day gets these too (the academy canceled), though not the ones for a day
   they gave up themselves. */
async function creditsOf(db, pid) { try { return (await db.collection('familyCredits').where('player', '==', pid).get()).docs.map((d) => d.data() || {}).filter((d) => isDate(d.date)).map((d) => ({ date: d.date, kind: 'credit', src: d.source || 'admin', why: d.reason || '' })); } catch (e) { return []; } }
/* what counts toward the credits of a player: every-day players count only what the academy gave */
function countable(p, days, credits) { return (everyDay(p) ? days.filter((d) => d.kind === 'makeup' || d.kind === 'makeupx') : days).concat(credits || []); }
async function grantCredit(db, p, o) {
  const date = isDate(o.date) ? o.date : CAL.todayET(); const src = o.source === 'rain' ? 'rain' : 'admin';
  const id = `${p.id}_${date}_${src}${src === 'admin' ? '_' + (o.key || Date.now()) : ''}`; const ref = db.doc('familyCredits/' + id);
  const had = await ref.get(); if (had.exists) return { id, fresh: false, until: monthEnd(date.slice(0, 7)) };
  await ref.set({ player: p.id, playerName: p.name || p.id, date, source: src, reason: S.clean(o.reason, 300), by: o.by || '', at: Date.now() });
  return { id, fresh: true, until: monthEnd(date.slice(0, 7)) };
}
/* tell a family something about its schedule: push and e-mail, never throwing */
async function tellOne(opts, email, title, said, tag) { if (!opts || !opts.tell || !email) return; try { await opts.tell(email, { push: { title, body: require('./notices').pushBody(said), url: '/family', tag: tag || 'schedule' }, subject: 'ProWorld: ' + title, text: `${said}\n\nProWorld Academy` }); } catch (e) { console.error('family notice error', e.message); } }
/* The 25th (brief 2C): every player with a make-up not used yet this month gets one reminder, with the last day. `only` limits it
   to some players (the test tool). The family's e-mail comes from the roster feed. */
async function creditReminders(db, today, tell, o) {
  o = o || {}; today = today || CAL.todayET(); const m = today.slice(0, 7); const out = { checked: 0, told: [] };
  let feed = { players: [] }; try { feed = await require('./feed').roster(db); } catch (e) { feed = { players: [] }; }
  const mail = new Map((feed.players || []).map((x) => [x.id, String((x.parent && x.parent.email) || '').trim().toLowerCase()]));
  const ids = new Set(); for (const col of ['familyDays', 'familyCredits']) { try { (await db.collection(col).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.player && String(x.date || '').slice(0, 7) === m) ids.add(x.player); }); } catch (e) { /* none */ } }
  for (const pid of ids) {
    if (o.only && !o.only.includes(pid)) continue; out.checked++;
    const snap = await db.doc('players/' + pid).get(); if (!snap.exists) continue; const p = Object.assign({ id: pid }, snap.data() || {});
    const left = makeupsLeft(countable(p, await daysOf(db, pid, today), await creditsOf(db, pid)), 0, m); if (left < 1) continue;
    const key = `familyCredits/_reminded_${pid}_${m}`; if (!o.force && (await db.doc(key).get()).exists) continue;
    const short = ROSTER.shortName(p.name); const email = (o.emailOf && o.emailOf(pid)) || mail.get(pid) || '';
    await tellOne({ tell }, email, `${short} has ${left} make-up${left === 1 ? '' : 's'} to use`, `${short} has ${left} make-up${left === 1 ? '' : 's'} to use by ${sayDay(monthEnd(m))}. ${left === 1 ? 'It does' : 'They do'} not move to the next month. Open the app and tap Book now.`, 'credit-' + pid);
    await db.doc(key).set({ at: Date.now(), left, month: m, kind: 'reminder' }); out.told.push({ player: pid, left, email: !!email });
  }
  return out;
}
/* A package about to run out (owners, Dec 20, 2026): "remind before anything expires", 30 days and 7 days before. One reminder for
   each mark and each package end date, only while sessions are left. `only` limits it to some players (tests). A reminder asked for
   late (a package bought with less than 30 days left cannot happen; a missed night can) is still sent once, on the next night. */
const PACK_MARKS = [30, 7];
async function packReminders(db, today, tell, o) {
  o = o || {}; today = today || CAL.todayET(); const out = { checked: 0, told: [] };
  let feed = { players: [] }; try { feed = await require('./feed').roster(db); } catch (e) { feed = { players: [] }; }
  const mail = new Map((feed.players || []).map((x) => [x.id, String((x.parent && x.parent.email) || '').trim().toLowerCase()]));
  let docs = []; try { docs = (await db.collection('players').get()).docs; } catch (e) { docs = []; }
  for (const d of docs) {
    const p = Object.assign({ id: d.id }, d.data() || {}); if (o.only && !o.only.includes(p.id)) continue;
    if (!(Array.isArray(p.purchases) && p.purchases.some((x) => x && x.kind === 'pack'))) continue; out.checked++;
    let pk = null; try { pk = await packOf(db, p, today); } catch (e) { pk = null; }
    if (!pk || !(pk.left > 0) || !pk.expires) continue;
    const mark = PACK_MARKS.slice().reverse().find((n) => CAL.addDays(today, n) >= pk.expires); if (!mark) continue;      // 7 first: the closest mark reached
    const key = `familyCredits/_packrem_${p.id}_${pk.expires}_${mark}`; if ((await db.doc(key).get()).exists) continue;
    const short = ROSTER.shortName(p.name); const email = (o.emailOf && o.emailOf(p.id)) || mail.get(p.id) || '';
    const n = pk.left + ' session' + (pk.left === 1 ? '' : 's'); const last = pk.expires === today ? 'today' : 'on ' + sayDay(pk.expires);
    await tellOne({ tell }, email, `${short}: ${n} left in the package`, `${short} has ${n} left in the package. The package runs out ${last}, and sessions not used by then are gone. Open the app and book ${pk.left === 1 ? 'it' : 'them'}.`, 'pack-' + p.id);
    await db.doc(key).set({ at: Date.now(), left: pk.left, expires: pk.expires, mark, kind: 'reminder' }); out.told.push({ player: p.id, left: pk.left, expires: pk.expires, mark, email: !!email });
  }
  return out;
}
/* The make-up picker (Dec 17, 2026, brief 2B): every session of the player's own program with a free spot, from now to the end of the
   month, not only the usual days. A session's room is settings/capacity (set in Admin): { groups: { <group>: n }, default: n }; with no
   number on file a session is open. Who is expected: the group's active players who train that weekday, less the ones marked away,
   plus the make-ups already placed there. Today's session can be taken up to MAKEUP.book_hours_before hours before it starts. */
const BOOK_HOURS = Number(MAKEUP.book_hours_before != null ? MAKEUP.book_hours_before : 2);
function startHour(t) { const m = /(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?/i.exec(String(t || '')); if (!m) return null; let h = Number(m[1]); const ap = (m[3] || (/PM/i.test(String(t)) ? 'PM' : /AM/i.test(String(t)) ? 'AM' : '')).toUpperCase(); if (ap === 'PM' && h < 12) h += 12; if (ap === 'AM' && h === 12) h = 0; return h + Number(m[2] || 0) / 60; }
function timeOf(p, d) { const en = p.enroll || {}; let byDay = {}; try { byDay = require('./coachcal').timesByDay(en) || {}; } catch (e) { byDay = {}; } const prog = en.program ? CAT.program(en.program) : null; return byDay[dowOf(d).toLowerCase()] || (en.pbp && en.pbp.time) || en.time || (prog && prog.time) || ''; }
async function capacityOf(db, group) { try { const x = await db.doc('settings/capacity').get(); const c = x.exists ? (x.data() || {}) : {}; const n = Number((c.groups || {})[group] != null ? (c.groups || {})[group] : c.default); return Number.isFinite(n) && n > 0 ? Math.round(n) : null; } catch (e) { return null; } }
async function expectedOn(db, p, dates) {
  const out = {}; let mates = [];
  /* a player with no group (the staff test) is counted with the players of the same program */
  const progId = (p.enroll || {}).program || '-';
  try { mates = (await (p.group ? db.collection('players').where('group', '==', p.group) : db.collection('players').where('enroll.program', '==', progId)).get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})).filter((x) => !['finished', 'away'].includes(String(x.status || 'active'))); } catch (e) { mates = []; }
  const ids = new Set(mates.map((x) => x.id));
  for (const d of dates) {
    let marks = []; try { marks = (await db.collection('familyDays').where('date', '==', d).get()).docs.map((x) => x.data() || {}); } catch (e) { marks = []; }
    const away = new Set(marks.filter((m) => m.kind === 'away').map((m) => m.player));
    out[d] = mates.filter((x) => trainDays(x).includes(dowOf(d)) && !away.has(x.id)).length + marks.filter((m) => m.kind === 'makeup' && ids.has(m.player)).length;
  }
  return out;
}
/* the day a make-up stands for: the earliest day canceled in time that month that no make-up stands for yet */
function forDay(have, mth) { const taken = new Set(have.filter((x) => (x.kind === 'makeup' || x.kind === 'makeupx') && x.for).map((x) => x.for)); const a = have.filter((x) => x.kind === 'away' && !x.late && String(x.date).slice(0, 7) === mth && !taken.has(x.date)).map((x) => x.date).sort(); return a[0] || ''; }
async function makeupOptions(db, p, have, today, hour, month) {
  const mth = /^\d{4}-\d{2}$/.test(month || '') ? month : today.slice(0, 7); const end = monthEnd(mth); const from = today > mth + '-01' ? today : mth + '-01';
  const list = []; const open = openDays(p); const mine = trainDays(p);
  for (let d = from; d <= end; d = CAL.addDays(d, 1)) {
    if (!open.includes(dowOf(d)) || !isOpen(d)) continue;
    const on = have.find((x) => x.date === d); if (on && on.kind !== 'away') continue;
    if (mine.includes(dowOf(d)) && !on) continue;                                   // already trains that day
    if (on && on.kind === 'away') continue;                                         // a day given up is not offered back here: Coming after all does that
    const time = timeOf(p, d);
    if (d === today) { const st = startHour(time); if (st == null || hour > st - BOOK_HOURS) continue; }
    list.push({ date: d, dow: dowOf(d), time });
  }
  const cap = await capacityOf(db, p.group || (p.enroll || {}).program || ''); const exp = cap ? await expectedOn(db, p, list.map((x) => x.date)) : {};
  const coach = [p.coach, p.coach2].filter(Boolean).map((c) => String(c).split(' ')[0]).join(' and ');
  const options = list.map((x) => { const left = cap ? Math.max(0, cap - (exp[x.date] || 0)) : null; return Object.assign(x, { coach, spots: left, full: left === 0 }); });
  return { month: mth, until: end, capacity: cap, options, free: options.filter((o) => !o.full).length, for: forDay(have, mth) };
}
async function days(db, who, body, players, opts) {
  opts = opts || {}; body = body || {}; const today = opts.today || CAL.todayET(); const hour = opts.hour != null ? Number(opts.hour) : (opts.today ? 0 : hourET());
  const p = (players || []).find((x) => x.id === S.clean(body.player, 60));
  if (!p) throw S.err(404, 'player', 'Which player?');
  const action = String(body.action || '');
  const ref = (d) => db.doc(`familyDays/${p.id}_${d}`);
  const base = { player: p.id, playerName: p.name || p.id, email: who.email, at: Date.now() };
  const have = await daysOf(db, p.id, today);
  const all = countable(p, have, await creditsOf(db, p.id));                         // what the credits are counted on
  const range = () => {
    const from = S.clean(body.from || body.date, 10); let to = S.clean(body.to || body.from || body.date, 10);
    if (!isDate(from) || !isDate(to)) throw S.err(400, 'date', 'Pick the day.');
    if (to < from) to = from;
    if (from < today) throw S.err(400, 'past', 'That day has passed.');
    if (to > CAL.addDays(from, MAX_RANGE)) throw S.err(400, 'long', 'For more than two months away, write to Admin so the plan can be put on hold.');
    const out = []; for (let d = from; d <= to; d = CAL.addDays(d, 1)) out.push(d); return { from, to, all: out };
  };
  if (action === 'away') {
    const r = range(); const mine = trainDays(p); const set = mine.length ? mine : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const hit = r.all.filter((d) => (set.includes(dowOf(d)) && isOpen(d)) || have.some((x) => x.date === d && x.kind === 'makeup'));
    if (!hit.length) throw S.err(400, 'none', `${ROSTER.shortName(p.name)} has no training on ${r.from === r.to ? 'that day' : 'those days'}.`);
    const late = hit.filter((d) => !inTimeToCancel(d, today, hour));
    /* why, and a note (Dec 17, 2026, brief 2A): kept on the day, said to the desk and the director; never a family contact detail */
    const why = REASONS[String(body.reason || '').toLowerCase()] || ''; const note = S.clean(body.note, 300);
    for (const d of hit) await ref(d).set(Object.assign({ date: d, kind: 'away' }, late.includes(d) ? { late: true } : {}, why ? { reason: String(body.reason).toLowerCase() } : {}, note ? { note } : {}, base));
    await NOTIFY.slack(db, 'desk', `*Away* — ${p.name}`, [r.from === r.to ? sayDay(r.from) : `${sayDay(r.from)} to ${sayDay(r.to)} · ${hit.length} session${hit.length === 1 ? '' : 's'}`, `Marked by the family (${who.email}) in the client account. The attendance board already has it.`, late.length ? `${late.length === hit.length ? 'Marked' : late.length + ' of them marked'} after ${cutoffWords()}: no make-up.` : '', why ? `Reason: ${why}.` : '', note].filter(Boolean));
    const grp = p.enroll && (p.enroll.programShort || p.enroll.programName) ? ` (${p.enroll.programShort || p.enroll.programName})` : '';
    await tellDirector(db, p, `*${p.name}*${grp} cannot make it: ${r.from === r.to || hit.length === 1 ? dowOf(hit[0]) + ' ' + sayDay(hit[0]) : `${sayDay(hit[0])} to ${sayDay(hit[hit.length - 1])}, ${hit.length} sessions`}. The family marked it in the app${why ? ' (' + why.toLowerCase() + ')' : ''}. The attendance shows the player greyed out.`);
    /* what the family got, said back so the app can keep it on screen, and sent as a notice (push and e-mail, R-032) */
    const none = everyDay(p) || isFlex(p); const inTime = hit.filter((d) => !late.includes(d));
    const byMonth = {}; if (!none) inTime.forEach((d) => { byMonth[d.slice(0, 7)] = (byMonth[d.slice(0, 7)] || 0) + 1; });
    const credits = Object.keys(byMonth).sort().map((m) => ({ month: m, n: byMonth[m], until: monthEnd(m) }));
    const short = ROSTER.shortName(p.name); const tm = p.enroll && p.enroll.time ? ', ' + p.enroll.time : '';
    const when = hit.length === 1 ? `${dowOf(hit[0])} ${sayDay(hit[0])}${tm}` : `${sayDay(hit[0])} to ${sayDay(hit[hit.length - 1])} (${hit.length} sessions)`;
    const got = everyDay(p) ? `${short} trains every day the program runs, so there is no make-up for a missed day.` : isFlex(p) ? 'The session goes back to the package.' : credits.length ? credits.map((c) => `${c.n} make-up${c.n === 1 ? '' : 's'} added, use by ${sayDay(c.until)}`).join('; ') + '.' + (late.length ? ` ${late.length} session${late.length === 1 ? '' : 's'} canceled after ${cutoffWords()}: no make-up.` : '') : `No make-up: canceled after ${cutoffWords()}. The coach knows.`;
    const said = `${short} won't be at ${when}. ${got}`;
    if (opts.tell) { try { await opts.tell(who.email, { push: { title: `${short}: not coming`, body: require('./notices').pushBody(said), url: '/family', tag: 'away-' + p.id }, subject: `ProWorld: ${short} is marked not coming`, text: `${said}\n\nChanged your mind? Open the app and tap "Coming after all" before the session starts.\n\nProWorld Academy` }); } catch (e) { console.error('family away notice error', e.message); } }
    return { ok: true, action, dates: hit, late, cutoff: cutoffWords(), credits, noMakeup: everyDay(p), flex: isFlex(p), said };
  }
  if (action === 'back') {
    const r = range(); const hit = have.filter((x) => x.kind === 'away' && x.date >= r.from && x.date <= r.to).map((x) => x.date);
    /* the credit of this day was already used for a make-up (brief 2A, step 4): say so first; with `cancelMakeup` the make-up day goes too */
    const drop = [];
    if (!everyDay(p) && !isFlex(p)) for (const m of [...new Set(hit.map((d) => d.slice(0, 7)))]) {
      const inM = (x) => String(x.date).slice(0, 7) === m; const going = hit.filter((d) => d.slice(0, 7) === m);
      const credits = have.filter((x) => x.kind === 'away' && !x.late && inM(x) && !going.includes(x.date)).length + all.filter((x) => x.kind === 'credit' && inM(x)).length;
      const used = have.filter((x) => x.kind === 'makeup' && !x.pack && inM(x) && x.date >= today).map((x) => x.date).sort().reverse();
      const placed = have.filter((x) => x.kind === 'makeup' && !x.pack && inM(x)).length;
      for (let over = placed - credits; over > 0 && used.length; over--) drop.push(used.shift());
    }
    if (drop.length && body.cancelMakeup !== true) return { ok: false, action, needs: 'makeup', makeups: drop.sort(), dates: hit };
    for (const d of drop) await ref(d).delete();
    for (const d of hit) await ref(d).delete();
    if (hit.length) await NOTIFY.slack(db, 'desk', `*Coming after all* — ${p.name}`, [hit.length === 1 ? sayDay(hit[0]) : `${sayDay(hit[0])} to ${sayDay(hit[hit.length - 1])} · ${hit.length} sessions`, `Changed by the family (${who.email}) in the client account.`, drop.length ? `The make-up day${drop.length === 1 ? '' : 's'} that used the make-up ${drop.length === 1 ? 'is' : 'are'} taken off too: ${drop.map(sayDay).join(', ')}.` : ''].filter(Boolean));
    if (hit.length) await tellDirector(db, p, `*${p.name}* is coming after all: ${hit.length === 1 ? dowOf(hit[0]) + ' ' + sayDay(hit[0]) : `${sayDay(hit[0])} to ${sayDay(hit[hit.length - 1])}`}. The family changed it in the app.`);
    if (hit.length) await tellOne(opts, who.email, `${ROSTER.shortName(p.name)}: coming after all`, `${ROSTER.shortName(p.name)} is back on the schedule for ${hit.length === 1 ? dowOf(hit[0]) + ' ' + sayDay(hit[0]) : sayDay(hit[0]) + ' to ' + sayDay(hit[hit.length - 1])}. Any make-up from ${hit.length === 1 ? 'this day' : 'these days'} is removed.${drop.length ? ' The make-up day on ' + drop.map(sayDay).join(', ') + ' is taken off too.' : ''}`, 'away-' + p.id);
    return { ok: true, action, dates: hit, makeupsOff: drop };
  }
  if (action === 'options') {
    const mth = /^\d{4}-\d{2}$/.test(String(body.month || '')) ? String(body.month) : today.slice(0, 7);
    /* a player who trains every day has no free day of their own: a credit the academy gave (rain) goes to the desk, which finds the spot */
    if (everyDay(p)) { const l = makeupsLeft(all, 0, mth); return { ok: true, action, noMakeup: l < 1, options: [], free: 0, left: l, until: monthEnd(mth), month: mth, cutoff: cutoffWords() }; }
    const att = await attendance(db, [p], today);
    const out = await makeupOptions(db, p, have, today, hour, mth);
    return Object.assign({ ok: true, action, left: makeupsLeft(all, mth === today.slice(0, 7) ? att[p.id].missed : 0, mth), cutoff: cutoffWords(), bookHours: BOOK_HOURS }, out);
  }
  if (action === 'makeup') {
    const d = S.clean(body.date, 10);
    if (!isDate(d)) throw S.err(400, 'date', 'Pick the day.');
    if (d < today) throw S.err(400, 'past', 'That day has passed.');
    if (d > CAL.addDays(today, AHEAD)) throw S.err(400, 'far', 'Pick a day in the next three months.');
    if (everyDay(p)) throw S.err(400, 'credit', `${ROSTER.shortName(p.name)} trains every day of the program, so there is no make-up day. For anything else, write to Admin.`);
    if (trainDays(p).includes(dowOf(d)) && !have.some((x) => x.date === d && x.kind === 'away')) throw S.err(400, 'training', `${ROSTER.shortName(p.name)} already trains that day.`);
    if (!openDays(p).includes(dowOf(d)) || !isOpen(d)) throw S.err(400, 'closed', 'There is no session of this program that day.');
    if (have.some((x) => x.date === d && x.kind === 'makeup')) return { ok: true, action, dates: [d] };
    const att = await attendance(db, [p], today);
    const mth = d.slice(0, 7); const thisMonth = mth === today.slice(0, 7);
    if (makeupsLeft(all, thisMonth ? att[p.id].missed : 0, mth) < 1) throw S.err(400, 'credit', have.some((x) => x.kind === 'away') ? 'A make-up day is used in the same month as the day missed. Pick a day in that month, or write to Admin.' : `A make-up day goes with a session canceled by ${cutoffWords()}. Mark the day away in time first, or write to Admin.`);
    /* room and the hour (brief 2B): a full session is refused; today's session only up to two hours before it starts */
    if (d === today) { const st = startHour(timeOf(p, d)); if (st != null && hour > st - BOOK_HOURS) throw S.err(400, 'late', `A make-up is asked for up to ${BOOK_HOURS} hours before the session starts. Pick another day.`); }
    const cap = await capacityOf(db, p.group || (p.enroll || {}).program || ''); if (cap) { const exp = await expectedOn(db, p, [d]); if ((exp[d] || 0) >= cap) throw S.err(409, 'full', 'That session is full. Pick another one.'); }
    const stands = forDay(have, mth);
    /* after 6 PM the day before (or for today) the family asks; the director of the program decides, Admin if nobody does (owners, Dec 20, 2026) */
    if (!inTimeToBook(d, today, hour) && !(opts && opts.approved)) {
      const when = `${dowOf(d)} ${sayDay(d)}${timeOf(p, d) ? ', ' + timeOf(p, d) : ''}`;
      let open = []; try { open = (await db.collection('familyRequests').where('player', '==', p.id).get()).docs.map((x) => Object.assign({ id: x.id }, x.data() || {})).filter((x) => x.kind === 'makeup' && x.when === d && (x.state || 'open') === 'open'); } catch (e) { open = []; }
      if (open.length) return { ok: true, action, asked: true, id: open[0].id, dates: [], when };
      const rq = await db.collection('familyRequests').add({ email: who.email, name: who.name || '', kind: 'makeup', player: p.id, playerName: p.name || p.id, when: d, date: d, late: true, for: stands || '', text: `Make-up asked for ${when}. It is after ${cutoffBook()}, so the director of the program decides.`, at: Date.now(), state: 'open', source: 'family' });
      /* who is told (the director of the program at once, Admin if there is none or nobody answers overnight) is lib/makeupreq.js, called by the route */
      await tellOne(opts, who.email, `${ROSTER.shortName(p.name)}: make-up asked`, `You asked for a make-up for ${ROSTER.shortName(p.name)} on ${when}. After ${cutoffBook()} the director of the program decides. You get a notice with the answer.`, 'makeup-' + p.id);
      return { ok: true, action, asked: true, id: rq.id, dates: [], when };
    }
    await ref(d).set(Object.assign({ date: d, kind: 'makeup' }, stands ? { for: stands } : {}, base));
    await NOTIFY.slack(db, 'desk', `*Make-up day* — ${p.name}`, [`${dowOf(d)} ${sayDay(d)}`, `Picked by the family (${who.email}) in the client account. The attendance board expects the player that day. Not possible? Tell the family.`]);
    await tellDirector(db, p, `*${p.name}* comes for a make-up day: ${dowOf(d)} ${sayDay(d)}. The family picked it in the app. The attendance expects the player that day.`);
    await tellOne(opts, who.email, `${ROSTER.shortName(p.name)}: make-up booked`, `${ROSTER.shortName(p.name)} has a make-up session on ${dowOf(d)} ${sayDay(d)}${timeOf(p, d) ? ', ' + timeOf(p, d) : ''}${stands ? ', for the session of ' + dowOf(stands) + ' ' + sayDay(stands) : ''}. To take it off and keep the make-up, do it by ${cutoffWords()}.`, 'makeup-' + p.id);
    return { ok: true, action, dates: [d], for: stands, until: monthEnd(mth) };
  }
  /* Swap one session (brief 2G, R-060): Not coming and the make-up in one step. "Move Thu Dec 17 to…" lists the sessions of the same
     program with space in the same month. Everything is checked first, so the day is never given up without the new one being booked. */
  if (action === 'swap') {
    const from = S.clean(body.from, 10); const to = S.clean(body.date || body.to, 10); const short = ROSTER.shortName(p.name);
    if (!isDate(from)) throw S.err(400, 'date', 'Pick the day to move.');
    if (from < today) throw S.err(400, 'past', 'That day has passed.');
    if (everyDay(p)) throw S.err(400, 'credit', `${short} trains every day of the program, so there is no other day to move to. For anything else, write to Admin.`);
    if (isFlex(p)) throw S.err(400, 'flex', 'With a package, mark the day as not coming and book another one.');
    if (!trainDays(p).includes(dowOf(from)) || !isOpen(from) || have.some((x) => x.date === from)) throw S.err(400, 'none', `${short} has no training to move on that day.`);
    if (!inTimeToCancel(from, today, hour)) throw S.err(400, 'late', `A session is moved by ${cutoffWords()}. After that, mark it as not coming.`);
    const mth = from.slice(0, 7); const out = await makeupOptions(db, p, have, today, hour, mth);
    const options = out.options.filter((o) => o.date !== from);
    if (!to) return { ok: true, action, ask: true, from, month: mth, until: out.until, options, free: options.filter((o) => !o.full).length, cutoff: cutoffWords() };
    if (!isDate(to)) throw S.err(400, 'date', 'Pick the new day.');
    const o = options.find((x) => x.date === to);
    if (!o) throw S.err(400, 'closed', `Pick a session of this program in ${new Date(mth + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' })} that ${short} does not already train.`);
    if (o.full) throw S.err(409, 'full', 'That session is full. Pick another one.');
    await ref(from).set(Object.assign({ date: from, kind: 'away', swap: to }, base));
    await ref(to).set(Object.assign({ date: to, kind: 'makeup', for: from, swap: true }, base));
    const a = `${dowOf(from)} ${sayDay(from)}`; const b = `${dowOf(to)} ${sayDay(to)}${o.time ? ', ' + o.time : ''}`;
    await NOTIFY.slack(db, 'desk', `*Session moved* — ${p.name}`, [`${a} → ${b}`, `Moved by the family (${who.email}) in the client account. The attendance board already has both days.`]);
    await tellDirector(db, p, `*${p.name}* moved a session: not coming ${a}, coming ${b} instead. The family did it in the app. The attendance has both days.`);
    await tellOne(opts, who.email, `${short}: session moved`, `${short}'s session of ${a} is moved to ${b}. To change it again, do it by ${cutoffWords()}.`, 'makeup-' + p.id);
    return { ok: true, action, from, dates: [to], time: o.time || '', until: monthEnd(mth) };
  }
  /* An extra session from a package, for a child on a plan (owner, Dec 17, 2026: "The parent picks a day she does not train, the same
     way the makeup is picked"). It sits on the schedule like a make-up day, so the attendance expects the player; it uses one session
     of the package and no make-up. Taken off by the cut-off it goes back to the package; later it is used. */
  if (action === 'extra') {
    const d = S.clean(body.date, 10); const short = ROSTER.shortName(p.name);
    if (!isDate(d)) throw S.err(400, 'date', 'Pick the day.');
    if (d < today) throw S.err(400, 'past', 'That day has passed.');
    if (d > CAL.addDays(today, AHEAD)) throw S.err(400, 'far', 'Pick a day in the next three months.');
    if (isFlex(p)) throw S.err(400, 'flex', 'Book the session on the schedule.');
    const pk = await packOf(db, p, today);
    if (!pk || pk.left < 1) throw S.err(400, 'pack', `${short} has no extra sessions left. Buy a package or a single session in the app.`);
    if (trainDays(p).includes(dowOf(d)) && !have.some((x) => x.date === d && x.kind === 'away')) throw S.err(400, 'training', `${short} already trains that day.`);
    if (!openDays(p).includes(dowOf(d)) || !isOpen(d)) throw S.err(400, 'closed', 'There is no session of this program that day.');
    if (have.some((x) => x.date === d && x.kind === 'makeup')) throw S.err(409, 'there', `${short} already comes that day.`);
    if (pk.expires && d > pk.expires) throw S.err(400, 'expired', `The package is good until ${sayDay(pk.expires)}. Pick a day before that.`);
    if (d === today) { const st = startHour(timeOf(p, d)); if (st != null && hour > st - BOOK_HOURS) throw S.err(400, 'late', `A session is booked up to ${BOOK_HOURS} hours before it starts. Pick another day.`); }
    const cap = await capacityOf(db, p.group || (p.enroll || {}).program || ''); if (cap) { const exp = await expectedOn(db, p, [d]); if ((exp[d] || 0) >= cap) throw S.err(409, 'full', 'That session is full. Pick another one.'); }
    await ref(d).set(Object.assign({ date: d, kind: 'makeup', pack: true }, base));
    const now = await packOf(db, p, today);
    await NOTIFY.slack(db, 'desk', `*Extra session* — ${p.name}`, [`${dowOf(d)} ${sayDay(d)}`, `From the package (${now.left} of ${now.of} left). Picked by the family (${who.email}) in the client account. The attendance board expects the player that day.`]);
    await tellDirector(db, p, `*${p.name}* comes for an extra session: ${dowOf(d)} ${sayDay(d)}. The family picked it in the app, from a package. The attendance expects the player that day.`);
    await tellOne(opts, who.email, `${short}: extra session booked`, `${short} has an extra session on ${dowOf(d)} ${sayDay(d)}${timeOf(p, d) ? ', ' + timeOf(p, d) : ''}. ${now.left} of ${now.of} left in the package. To take it off and keep the session, do it by ${cutoffWords()}.`, 'extra-' + p.id);
    return { ok: true, action, dates: [d], pack: now };
  }
  if (action === 'nomakeup') {
    const d = S.clean(body.date, 10);
    if (!isDate(d) || d < today) throw S.err(400, 'date', 'Pick the day.');
    /* canceled by the cut-off, the credit comes back (same month); later, the credit is used up. `ask` only says which, changing nothing. */
    const inTime = inTimeToCancel(d, today, hour);
    if (body.ask === true) return Object.assign({ ok: true, action, dates: [d], ask: true, back: inTime, cutoff: cutoffWords(), until: monthEnd(d.slice(0, 7)) }, have.some((x) => x.date === d && x.kind === 'makeup' && x.pack) ? { pack: true } : {});
    if (have.some((x) => x.date === d && x.kind === 'makeup' && x.pack)) {           // an extra session from a package: in time it goes back to the package, later it is used
      if (inTime) await ref(d).delete(); else await ref(d).set({ kind: 'makeupx', cancelledAt: Date.now() }, { merge: true });
      await NOTIFY.slack(db, 'desk', `*Extra session removed* — ${p.name}`, [`${dowOf(d)} ${sayDay(d)}`, `Removed by the family (${who.email}).`, inTime ? 'In time: the session is back in the package.' : `After ${cutoffWords()}: the session is used.`]);
      await tellDirector(db, p, `*${p.name}* is not coming for the extra session: ${dowOf(d)} ${sayDay(d)}. The family took it off in the app.`);
      await tellOne(opts, who.email, `${ROSTER.shortName(p.name)}: extra session taken off`, `The extra session of ${dowOf(d)} ${sayDay(d)} is taken off. ${inTime ? 'It is back in the package.' : 'It was after ' + cutoffWords() + ', so the session is used.'}`, 'extra-' + p.id);
      return { ok: true, action, dates: [d], back: inTime, pack: true, cutoff: cutoffWords(), until: '' };
    }
    if (have.some((x) => x.date === d && x.kind === 'makeup')) {
      if (inTime) await ref(d).delete(); else await ref(d).set({ kind: 'makeupx', cancelledAt: Date.now() }, { merge: true });
      await NOTIFY.slack(db, 'desk', `*Make-up day removed* — ${p.name}`, [`${dowOf(d)} ${sayDay(d)}`, `Removed by the family (${who.email}).`, inTime ? 'In time: the make-up is back on the account.' : `After ${cutoffWords()}: the make-up is used.`]);
      await tellDirector(db, p, `*${p.name}* is not coming for the make-up day: ${dowOf(d)} ${sayDay(d)}. The family took it off in the app.`);
      await tellOne(opts, who.email, `${ROSTER.shortName(p.name)}: make-up taken off`, `The make-up session of ${dowOf(d)} ${sayDay(d)} is taken off. ${inTime ? 'The make-up is back: use it by ' + sayDay(monthEnd(d.slice(0, 7))) + '.' : 'It was after ' + cutoffWords() + ', so the make-up is used.'}`, 'makeup-' + p.id);
      return { ok: true, action, dates: [d], back: inTime, cutoff: cutoffWords(), until: monthEnd(d.slice(0, 7)) };
    }
    return { ok: true, action, dates: [d] };
  }
  if (action === 'week') {   // brief 2F: next week in one go, until Sunday 6 PM
    const menu = menuOf(p); if (!menu.length) throw S.err(400, 'fixed', 'This player has fixed training days.');
    const w = weekFor(p, today, hour);
    if (!w.open) throw S.err(400, 'closed', 'Next week closed on Sunday at 6 PM. Book a single day on the calendar when there is a spot.');
    const picks = body.picks && typeof body.picks === 'object' ? body.picks : {};
    const cur = (d) => { const x = have.find((y) => y.date === d && y.kind === 'book'); return x ? (x.sessions || []).length : 0; };
    const plan = weekDays(p, w).map((d) => ({ d, pick: (Array.isArray(picks[d]) ? picks[d] : []).map((x) => String(x)).filter((x, i, a) => menu.some((m) => m.id === x) && a.indexOf(x) === i) }));
    const total = plan.reduce((n, x) => n + x.pick.length, 0);
    const pk = await packOf(db, p, today); const delta = plan.reduce((n, x) => n + x.pick.length - cur(x.d), 0);
    if (pk && delta > pk.left) throw S.err(400, 'pack', `${ROSTER.shortName(p.name)} has ${pk.left} session${pk.left === 1 ? '' : 's'} left in the package. Pick fewer, or buy a new package.`);
    for (const x of plan) { if (x.pick.length) await ref(x.d).set(Object.assign({ date: x.d, kind: 'book', sessions: x.pick }, base)); else if (cur(x.d)) await ref(x.d).delete(); }
    const said = plan.filter((x) => x.pick.length).map((x) => `${dowOf(x.d)} ${x.pick.map((id) => (menu.find((m) => m.id === id) || {}).time).join(' + ')}`).join(', ');
    await NOTIFY.slack(db, 'desk', `*Week booked* — ${p.name}`, [`Week of ${sayDay(w.monday)} · ${total} session${total === 1 ? '' : 's'}${said ? ': ' + said : ''}`, `Picked by the family (${who.email}) in the client account.`]);
    return { ok: true, action, week: w.monday, sessions: total, dates: plan.filter((x) => x.pick.length).map((x) => x.d), pack: pk ? await packOf(db, p, today) : null };
  }
  if (action === 'book') {   // a by-the-session player picks the sessions of one day; an empty pick takes the day off again
    const menu = menuOf(p); if (!menu.length) throw S.err(400, 'fixed', 'This player has fixed training days. Mark a day away instead.');
    const d = S.clean(body.date, 10);
    if (!isDate(d) || d < today) throw S.err(400, 'date', 'Pick a day from today on.');
    if (d > CAL.addDays(today, AHEAD)) throw S.err(400, 'far', 'Pick a day in the next three months.');
    if (!openDays(p).includes(dowOf(d)) || !isOpen(d)) throw S.err(400, 'closed', 'There is no session that day.');
    const pick = (Array.isArray(body.sessions) ? body.sessions : []).map((x) => String(x)).filter((x) => menu.some((m) => m.id === x));
    const was = have.find((x) => x.date === d && x.kind === 'book');
    const pk = await packOf(db, p, today); const wasN = was ? (was.sessions || []).length : 0;
    if (pk && pick.length > wasN && pk.left < pick.length - wasN) throw S.err(400, 'pack', pk.left ? `${ROSTER.shortName(p.name)} has ${pk.left} session${pk.left === 1 ? '' : 's'} left in the package. Pick fewer, or buy a new package.` : `${ROSTER.shortName(p.name)} has no sessions left in the package. Buy a new package or a single session.`);
    if (pk && was && !pick.length && !inTimeToCancel(d, today, hour)) {              // taken off after 6 PM the day before: the session is used
      await ref(d).set(Object.assign({ date: d, kind: 'bookx', sessions: was.sessions || [] }, base));
      await NOTIFY.slack(db, 'desk', `*Session taken off late* — ${p.name}`, [`${dowOf(d)} ${sayDay(d)}`, `After ${cutoffWords()}: the session is used from the package. Changed by the family (${who.email}).`]);
      return { ok: true, action, dates: [d], sessions: [], used: true, pack: await packOf(db, p, today), said: `Taken off. It is after ${cutoffWords()}, so this session is used from the package.` };
    }
    if (!pick.length) { if (was) { await ref(d).delete(); await NOTIFY.slack(db, 'desk', `*Session taken off* — ${p.name}`, [`${dowOf(d)} ${sayDay(d)}`, `Changed by the family (${who.email}) in the client account.`]); } return { ok: true, action, dates: [d], sessions: [], pack: pk ? await packOf(db, p, today) : null }; }
    await ref(d).set(Object.assign({ date: d, kind: 'book', sessions: pick }, base));
    const said = pick.map((x) => { const m = menu.find((y) => y.id === x); return `${m.time} ${m.label}`; }).join(', ');
    await NOTIFY.slack(db, 'desk', `*Session booked* — ${p.name}`, [`${dowOf(d)} ${sayDay(d)} · ${said}`, `Picked by the family (${who.email}) in the client account. The attendance expects the player in ${pick.length === 1 ? 'that session' : 'those sessions'}.`]);
    let now = null;
    if (pk) {                                                                        // at 2 left and at 0: the family and Admin are told, once, as the number is reached
      now = await packOf(db, p, today); const short = ROSTER.shortName(p.name); const prog = CAT.program(pk.program); const name = CAT.display(prog ? prog.short : '') || 'session';
      for (const mark of [2, 0]) if (now.left <= mark && pk.left > mark && (mark === 0 || now.left > 0)) {
        const title = mark ? `${short} has 2 sessions left` : `${short} has used the last session`;
        await tellOne(opts, who.email, title, mark ? `${short} has 2 sessions left in the ${name} package. Buy another package in the app: open Enroll.` : `${short} has no sessions left in the ${name} package. Buy a new package or a single session in the app: open Enroll.`, 'pack-' + p.id);
        await NOTIFY.slack(db, 'desk', `*Package at ${mark}* — ${p.name}`, [`${name} package: ${now.left} of ${now.of} left${now.expires ? ', expires ' + sayDay(now.expires) : ''}.`, 'The family was told in the app and by e-mail.']);
      }
    }
    return { ok: true, action, dates: [d], sessions: pick, pack: now };
  }
  throw S.err(400, 'action', 'Unknown change.');
}

/* ── messages (Nov 17, 2026 — Antonio: "I should have my coaches that are linked to each player, and also the admin… for any
   question about registrations, billing and things like that") ──
   To a coach: the words land in that coach's chat with the family in the Coach Portal, as if the parent had texted the coach's
   number (lib/coachtext.js fromApp); the coach answers there, the answer goes to the parent's phone and shows here. To Admin:
   a request the front desk and the billing people read and answer (familyRequests, kind 'admin'). No staff name ever shows for Admin. */
const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
function coachesOf(p) { const out = []; for (const c of [p.coach, p.coach2, p.coach3]) { const n = firstName(c); const k = fold(n); if (k && !out.some((x) => x.key === k)) out.push({ key: k, name: n, full: c }); } return out; }
const ADMIN_KINDS = ['admin', 'message', 'change', 'court', 'private', 'makeup'];
function target(p, to) {
  const all = coachesOf(p); to = fold(to);
  if (to === 'all') { if (all.length < 2) throw S.err(400, 'to', 'Who is this for?'); return { conv: 'all', coaches: all, title: all.map((c) => 'Coach ' + c.name).join(' and ') }; }
  const one = all.find((c) => c.key === to); if (!one) throw S.err(400, 'to', 'Who is this for?');
  return { conv: one.key, coaches: [one], title: 'Coach ' + one.name };
}
async function chat(db, who, body, players) {
  body = body || {}; const to = fold(body.to);
  let reqs = [];
  try { reqs = (await db.collection('familyRequests').where('email', '==', who.email).get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})); } catch (e) { reqs = []; }
  const fromReq = (r) => { const out = [{ at: r.at || 0, dir: 'me', body: String(r.text || ''), tag: r.kind === 'admin' || r.kind === 'coach' ? '' : (REQUEST_KINDS[r.kind] || '') + (r.playerName ? ' · ' + ROSTER.shortName(r.playerName) : '') }]; if (r.reply) out.push({ at: r.repliedAt || (r.at || 0) + 1, dir: 'them', body: String(r.reply), by: 'Admin' }); return out; };
  if (to === 'admin') {
    const lines = []; reqs.filter((r) => ADMIN_KINDS.includes(r.kind)).forEach((r) => lines.push(...fromReq(r)));
    return { to: 'admin', title: 'Admin', lines: lines.sort((a, b) => a.at - b.at).slice(-200) };
  }
  const p = (players || []).find((x) => x.id === S.clean(body.player, 60)); if (!p) throw S.err(404, 'player', 'Which player?');
  const t = target(p, to);
  const lines = await require('./coachtext').appThread(db, p, who.email, t);
  reqs.filter((r) => r.kind === 'coach' && r.player === p.id && (r.appConv || '') === t.conv).forEach((r) => lines.push(...fromReq(r)));
  return { to: t.conv, player: p.id, title: t.title, lines: lines.sort((a, b) => a.at - b.at).slice(-200) };
}
async function message(db, who, body, players) {
  body = body || {}; const to = fold(body.to); const text = S.clean(body.text, 600);
  if (!text) throw S.err(400, 'text', 'Write your message first.');
  const p = (players || []).find((x) => x.id === S.clean(body.player, 60)) || null;
  if (to === 'admin') { const out = await request(db, who, { kind: 'admin', text, player: p ? p.id : '', name: body.name }, players); return { ok: true, to: 'admin', id: out.id }; }
  if (!p) throw S.err(404, 'player', 'Which player?');
  const t = target(p, to);
  const out = await require('./coachtext').fromApp(db, p, who, t, text);
  // a coach with no sign-in yet, or a family with no number on file: the front desk passes it on, so no message is lost
  if (out.missing.length) { const doc = { email: who.email, name: who.name || '', phone: '', kind: 'coach', player: p.id, playerName: p.name, text, when: '', at: Date.now(), state: 'open', source: 'family', appConv: t.conv, forCoach: out.missing.join(', ') };
    await db.collection('familyRequests').add(doc);
    await NOTIFY.slack(db, 'desk', `*Message for Coach ${out.missing.join(' and Coach ')}* — ${p.name}`, [`From ${who.name || who.email} · ${who.email}`, text, 'Written in the client account. This coach cannot be reached in the app yet: please pass it on.']); }
  return { ok: true, to: t.conv, reached: out.sent.length, passed: out.missing.length };
}

/* ── how to reach each coach and Admin from the family's own phone (Nov 18, 2026 — management: "they're using their own phone…
   add the options to text message, WhatsApp, or e-mail") ──
   A coach: the coach's own academy number (the JustCall number the coach texts from, so the text lands in the coach's Contact)
   and the coach's e-mail. A coach with no number of their own: the academy line. Admin: the academy line and info@. WhatsApp only
   shows where a WhatsApp number is on file (settings/contact.whatsapp for Admin, staff/<e-mail>.whatsapp for a coach): a link to
   a number that is not on WhatsApp opens an error. */
const ACADEMY_LINE = '+15614030008'; const ACADEMY_MAIL = 'info@proworldacademy.com';
async function waysOf(db, players) {
  const out = { admin: { sms: ACADEMY_LINE, email: ACADEMY_MAIL, whatsapp: '' }, coaches: {} };
  try {
    try { const x = await db.doc('settings/contact').get(); const c = x.exists ? (x.data() || {}) : {}; if (c.whatsapp) out.admin.whatsapp = String(c.whatsapp).replace(/[^\d+]/g, ''); if (c.sms) out.admin.sms = String(c.sms).replace(/[^\d+]/g, ''); if (c.email) out.admin.email = String(c.email); } catch (e) { /* the defaults */ }
    const CONTACTS = require('./contacts'); const COACHTEXT = require('./coachtext'); const staff = await CONTACTS.staffIndex(db);
    for (const p of players) for (const c of coachesOf(p)) {
      if (out.coaches[c.key]) continue;
      const st = CONTACTS.staffFor(staff, c.full || c.name);
      let own = ''; try { own = st ? await COACHTEXT.ownLine(db, { email: st.email, justcallNumber: st.justcallNumber }) : ''; } catch (e) { own = ''; }
      out.coaches[c.key] = { sms: own || ACADEMY_LINE, own: !!own, email: st ? st.email : '', whatsapp: st && st.whatsapp ? String(st.whatsapp).replace(/[^\d+]/g, '') : '' };
    }
  } catch (e) { console.error('family waysOf error', e.message); }
  return out;
}

/* ── more people on a player's messages (Nov 18, 2026 — management: "let's say my wife's number is not added and I want to include
   her… or a fitness trainer outside… give me the option to add numbers") ──
   The parent adds a name and a mobile number to the player's contact card (private/contact.extra, four at most). The coaches see
   that number with the family's others in Contact and can text it or put it in a group chat. The family only ever sees the name
   and the last four digits back. */
const tail4 = (v) => String(v || '').replace(/\D+/g, '').slice(-4);
async function peopleOf(db, pid) {
  try { const x = await db.doc(`players/${pid}/private/contact`).get(); const c = x.exists ? (x.data() || {}) : {}; return (Array.isArray(c.extra) ? c.extra : []).map((e) => ({ name: String(e.name || ''), tail: tail4(e.phone) })); } catch (e) { return []; }
}
async function people(db, who, body, players) {
  body = body || {}; const p = (players || []).find((x) => x.id === S.clean(body.player, 60)); if (!p) throw S.err(404, 'player', 'Which player?');
  const ref = db.doc(`players/${p.id}/private/contact`); const snap = await ref.get(); const c = snap.exists ? (snap.data() || {}) : {};
  let extra = Array.isArray(c.extra) ? c.extra.slice() : [];
  if (body.remove) { const t = tail4(body.remove); const nm = fold(body.name); extra = extra.filter((e) => !(tail4(e.phone) === t && (!nm || fold(e.name) === nm))); }
  else {
    const name = S.clean(body.name, 60); let digits = String(body.phone || '').replace(/\D+/g, ''); if (digits.length === 10) digits = '1' + digits;
    if (!name) throw S.err(400, 'name', 'Whose number is it?');
    if (digits.length < 11 || digits.length > 15) throw S.err(400, 'phone', 'That does not look like a mobile number. Include the area code.');
    if (extra.some((e) => String(e.phone).replace(/\D+/g, '') === digits)) throw S.err(400, 'dup', 'That number is already on the list.');
    if (extra.length >= 4) throw S.err(400, 'full', 'Four extra numbers is the most. Remove one first.');
    extra.push({ name, phone: '+' + digits, by: who.email, at: Date.now() });
    // one text of consent to the new number (Nov 18, 2026 — management: "the other person should just get a text of consent"): who added them, for which player, and how to stop
    let told = false; try { told = await NOTIFY.text(db, '+' + digits, `${who.name || 'A parent'} added you to ${ROSTER.shortName(p.name)}'s messages at ProWorld Academy. The coaches may text you about ${ROSTER.shortName(p.name)}'s training. Reply STOP if you do not want these texts.`); } catch (e) { told = false; }
    extra[extra.length - 1].told = told;
    await NOTIFY.slack(db, 'desk', `*New number on a player's messages* — ${p.name}`, [`${name} · number ending ${digits.slice(-4)}`, `Added by the family (${who.email}) in the client account. The coaches see it in Contact.`]);
  }
  await ref.set({ extra, updatedAt: Date.now() }, { merge: true });
  return { ok: true, people: extra.map((e) => ({ name: e.name, tail: tail4(e.phone) })) };
}

/* ── the account (Nov 19, 2026 — management: "a client in their portal has account information: change e-mails, add a parent,
   add phone numbers, add a different e-mail, save a card") ──
   What the family sees: the e-mails that can sign in (the main one is where the academy writes), the phone numbers on file, and
   whether a card is saved. What it can do: add a parent or a contact (a name with an e-mail, a mobile, or both), make another
   e-mail the main one, remove what it added. The card itself is kept by Stripe, on Stripe's own page; nothing of it is here.
   players/<id>/private/contact.logins = [{ email, name, by, at }] and familyLogins/<e-mail>.players mirror each other. */
const isEmail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v || ''));
const low = (v) => String(v || '').trim().toLowerCase();
async function contactOf(db, pid) { try { const x = await db.doc(`players/${pid}/private/contact`).get(); return x.exists ? (x.data() || {}) : {}; } catch (e) { return {}; } }
async function accountOf(db, who, players, customers) {
  const emails = new Map(); const phones = new Map();
  for (const p of players || []) {
    const c = await contactOf(db, p.id);
    const main = low(c.email); if (main) emails.set(main, Object.assign(emails.get(main) || {}, { email: main, name: String(c.guardian || ''), main: true }));
    for (const l of (Array.isArray(c.logins) ? c.logins : [])) { const e = low(l.email); if (e && !emails.has(e)) emails.set(e, { email: e, name: String(l.name || ''), main: false }); }
    [[c.phone, 'On file'], [c.phone2, 'On file']].forEach(([ph, w]) => { const t = tail4(ph); if (t && !phones.has(t)) phones.set(t, { tail: t, name: w, fixed: true }); });
    for (const x of (Array.isArray(c.extra) ? c.extra : [])) { const t = tail4(x.phone); if (t && !phones.has(t)) phones.set(t, { tail: t, name: String(x.name || ''), fixed: false }); }
  }
  if (!emails.has(who.email)) emails.set(who.email, { email: who.email, name: who.name || '', main: !Array.from(emails.values()).some((e) => e.main) });
  return { email: who.email, emails: Array.from(emails.values()).map((e) => Object.assign(e, { me: e.email === who.email })).sort((a, b) => (b.main ? 1 : 0) - (a.main ? 1 : 0) || a.email.localeCompare(b.email)),
    phones: Array.from(phones.values()), card: (customers || []).some((c) => c.hasCard), hasBilling: (customers || []).length > 0 };
}
async function account(db, who, body, players) {
  body = body || {}; players = players || []; if (!players.length) throw S.err(404, 'player', 'There is no player on this account yet.');
  const act = S.clean(body.action, 20); const short = players.map((p) => ROSTER.shortName(p.name)).join(' and ');
  const setLogin = async (email, add) => {
    const ref = db.doc('familyLogins/' + email); const snap = await ref.get(); const cur = new Set(snap.exists ? ((snap.data() || {}).players || []) : []);
    players.forEach((p) => (add ? cur.add(p.id) : cur.delete(p.id)));
    await ref.set({ players: Array.from(cur), by: who.email, updatedAt: Date.now() }, { merge: true });
  };
  if (act === 'add') {
    const name = S.clean(body.name, 60); const email = low(S.clean(body.email, 120)); let digits = String(body.phone || '').replace(/\D+/g, ''); if (digits.length === 10) digits = '1' + digits;
    if (!name) throw S.err(400, 'name', 'What is their name?');
    if (!email && !digits) throw S.err(400, 'what', 'Add an e-mail, a mobile number, or both.');
    if (email && !isEmail(email)) throw S.err(400, 'email', 'That e-mail does not look right.');
    if (digits && (digits.length < 11 || digits.length > 15)) throw S.err(400, 'phone', 'That does not look like a mobile number. Include the area code.');
    let addedEmail = false, addedPhone = false, told = false;
    for (const p of players) {
      const ref = db.doc(`players/${p.id}/private/contact`); const c = await contactOf(db, p.id); const patch = {};
      if (email && low(c.email) !== email) { const logins = Array.isArray(c.logins) ? c.logins.slice() : []; if (!logins.some((l) => low(l.email) === email)) { if (logins.length >= 4) throw S.err(400, 'full', 'Four extra e-mails is the most. Remove one first.'); logins.push({ email, name, by: who.email, at: Date.now() }); patch.logins = logins; addedEmail = true; } }
      if (digits) { const extra = Array.isArray(c.extra) ? c.extra.slice() : []; const on = [c.phone, c.phone2].concat(extra.map((e) => e.phone)).some((x) => String(x || '').replace(/\D+/g, '').slice(-10) === digits.slice(-10));
        if (!on) { if (extra.length >= 4) throw S.err(400, 'full', 'Four extra numbers is the most. Remove one first.'); extra.push({ name, phone: '+' + digits, by: who.email, at: Date.now() }); patch.extra = extra; addedPhone = true; } }
      if (Object.keys(patch).length) await ref.set(Object.assign(patch, { updatedAt: Date.now() }), { merge: true });
    }
    if (email) await setLogin(email, true);
    if (!addedEmail && !addedPhone) throw S.err(400, 'dup', 'That is already on your account.');
    if (addedPhone) { try { told = await NOTIFY.text(db, '+' + digits, `${who.name || 'A parent'} added you to ${short}'s account at ProWorld Academy. The coaches may text you about training. Reply STOP if you do not want these texts.`); } catch (e) { told = false; } }
    try { await NOTIFY.slack(db, 'desk', `*A family added a contact to its account* — ${players.map((p) => p.name).join(', ')}`, [`${name}${addedEmail ? ' · an e-mail that can now sign in' : ''}${addedPhone ? ' · a number ending ' + digits.slice(-4) : ''}`, `Added by the family (${who.email}) in the client account.`]); } catch (e) { /* a notice only */ }
    return { ok: true, addedEmail, addedPhone, told };
  }
  if (act === 'email-remove') {
    const email = low(body.email); if (!email) throw S.err(400, 'email', 'Which e-mail?');
    if (email === who.email) throw S.err(400, 'self', 'That is the e-mail you are signed in with. Sign in with another one to remove it.');
    for (const p of players) { const c = await contactOf(db, p.id); if (low(c.email) === email) throw S.err(400, 'main', 'That is the main e-mail. Make another one the main e-mail first.');
      const logins = (Array.isArray(c.logins) ? c.logins : []).filter((l) => low(l.email) !== email); await db.doc(`players/${p.id}/private/contact`).set({ logins, updatedAt: Date.now() }, { merge: true }); }
    await setLogin(email, false); return { ok: true };
  }
  if (act === 'email-main') {
    const email = low(body.email); if (!isEmail(email)) throw S.err(400, 'email', 'Which e-mail?');
    for (const p of players) {
      const c = await contactOf(db, p.id); const old = low(c.email); if (old === email) continue;
      let logins = Array.isArray(c.logins) ? c.logins.slice() : []; const mine = logins.find((l) => low(l.email) === email);
      if (!mine && email !== who.email) throw S.err(400, 'unknown', 'Add that e-mail to the account first.');
      logins = logins.filter((l) => low(l.email) !== email);
      if (old && !logins.some((l) => low(l.email) === old)) logins.push({ email: old, name: String(c.guardian || ''), by: who.email, at: Date.now() });   // the old one still signs in, until the family removes it
      await db.doc(`players/${p.id}/private/contact`).set({ email, logins, updatedAt: Date.now() }, { merge: true });
      if (old) { const ref = db.doc('familyLogins/' + old); const sn = await ref.get(); const cur = new Set(sn.exists ? ((sn.data() || {}).players || []) : []); cur.add(p.id); await ref.set({ players: Array.from(cur), by: who.email, updatedAt: Date.now() }, { merge: true }); }
    }
    await setLogin(email, true);
    try { await NOTIFY.slack(db, 'desk', `*A family changed its main e-mail* — ${players.map((p) => p.name).join(', ')}`, [`Changed by the family (${who.email}) in the client account. The old e-mail still signs in until they remove it.`]); } catch (e) { /* a notice only */ }
    try { FEED.forget && FEED.forget(); forgetParents(); } catch (e) { /* the feed refreshes within a minute */ }
    return { ok: true };
  }
  /* The family keeps its own profile (Nov 19, 2026 — management: "they should be able to change their profile themselves, and any
     change updates the player's profile"): the parent's name and the numbers on file. The change is written on every player of
     the family, so the coaches' Contact and the player's page show it at once. The front desk is told. */
  if (act === 'name') {
    const name = S.clean(body.name, 80); if (!name || name.length < 2) throw S.err(400, 'name', 'What is your name?');
    for (const p of players) { const c = await contactOf(db, p.id); const patch = {};
      if (!low(c.email) || low(c.email) === who.email) patch.guardian = name;
      else { const logins = (Array.isArray(c.logins) ? c.logins : []).map((l) => (low(l.email) === who.email ? Object.assign({}, l, { name }) : l)); patch.logins = logins; }
      await db.doc(`players/${p.id}/private/contact`).set(Object.assign(patch, { updatedAt: Date.now() }), { merge: true }); }
    try { await NOTIFY.slack(db, 'desk', `*A family changed the name on its account* — ${players.map((p) => p.name).join(', ')}`, [`Now: ${name}`, `Changed by the family (${who.email}) in the client account.`]); } catch (e) { /* a notice only */ }
    try { FEED.forget && FEED.forget(); forgetParents(); } catch (e) { /* refreshes within a minute */ }
    return { ok: true };
  }
  if (act === 'phone-change') {
    const t = tail4(body.tail); let digits = String(body.phone || '').replace(/\D+/g, ''); if (digits.length === 10) digits = '1' + digits;
    if (!t) throw S.err(400, 'phone', 'Which number?');
    if (digits.length < 11 || digits.length > 15) throw S.err(400, 'phone', 'That does not look like a mobile number. Include the area code.');
    const next = '+' + digits; let n = 0;
    for (const p of players) { const c = await contactOf(db, p.id); const patch = {};
      if (tail4(c.phone) === t) patch.phone = next; else if (tail4(c.phone2) === t) patch.phone2 = next;
      else if ((Array.isArray(c.extra) ? c.extra : []).some((x) => tail4(x.phone) === t)) patch.extra = c.extra.map((x) => (tail4(x.phone) === t ? Object.assign({}, x, { phone: next, by: who.email, at: Date.now() }) : x));
      if (Object.keys(patch).length) { n++; await db.doc(`players/${p.id}/private/contact`).set(Object.assign(patch, { updatedAt: Date.now() }), { merge: true }); } }
    if (!n) throw S.err(404, 'phone', 'That number is not on this account.');
    let told = false; try { told = await NOTIFY.text(db, next, `This number is now on file for ${short} at ProWorld Academy. The coaches may text you about training. Reply STOP if you do not want these texts.`); } catch (e) { told = false; }
    try { await NOTIFY.slack(db, 'desk', `*A family changed a phone number on its account* — ${players.map((p) => p.name).join(', ')}`, [`The number ending ${t} is now one ending ${digits.slice(-4)}.`, `Changed by the family (${who.email}) in the client account. The coaches' Contact uses the new number.`]); } catch (e) { /* a notice only */ }
    try { FEED.forget && FEED.forget(); forgetParents(); } catch (e) { /* refreshes within a minute */ }
    return { ok: true, told };
  }
  if (act === 'phone-remove') {
    const t = tail4(body.tail); if (!t) throw S.err(400, 'phone', 'Which number?');
    let n = 0; for (const p of players) { const c = await contactOf(db, p.id); const extra = Array.isArray(c.extra) ? c.extra : []; const keep = extra.filter((e) => tail4(e.phone) !== t); if (keep.length !== extra.length) { n++; await db.doc(`players/${p.id}/private/contact`).set({ extra: keep, updatedAt: Date.now() }, { merge: true }); } }
    if (!n) throw S.err(400, 'fixed', 'That number is the one on file with the academy. Write to Admin to change it.');
    return { ok: true };
  }
  throw S.err(400, 'action', 'Unknown action.');
}

/* ── renewing here (Nov 18, 2026 — management: "now that we have the clients in the programs they're in, we renew them through our
   app… December 1st") ──
   A player brought over from Play by Point with no plan here yet gets a "Renew" card: the program and the days-a-week plan read
   from Play by Point, the days the child is booked on, billing from the next 1st. A plan our catalog does not sell online (one
   day a week, four days, a pack of sessions, a drop-in) says so, and the card sends the parent to Admin. */
/* Billed in the app (Dec 17, 2026, Lorenzo: the January launch size is open): a family brought over from Play by Point is offered its
   plan here (the Renew card, which starts the monthly charge) only when its program is switched on in Admin, or the family itself is.
   Both are OFF by default: until an owner turns one on, that family keeps being billed where it is today and the app charges nothing.
   settings/billing.inApp = { programs: { <program id>: true }, families: { <e-mail>: true } }; `invite` has the same shape. */
async function inAppSettings(db) { try { const x = await db.doc('settings/billing').get(); const d = x.exists ? (x.data() || {}) : {}; const sh = (o) => ({ programs: Object.assign({}, (o || {}).programs), families: Object.assign({}, (o || {}).families) }); return { inApp: sh(d.inApp), invite: sh(d.invite) }; } catch (e) { return { inApp: { programs: {}, families: {} }, invite: { programs: {}, families: {} } }; } }
function programIdOf(p) { const en = p.enroll || {}; if (en.program) return en.program; const nm = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase(); const pr = CAT.PROGRAMS.find((x) => nm(x.name) === nm(en.programName) || (Array.isArray(x.aka) && x.aka.some((k) => nm(k) === nm(en.programName)))); return pr ? pr.id : ''; }
function billedInApp(set, p, email) { const s = (set && set.inApp) || { programs: {}, families: {} }; return s.families[String(email || '').toLowerCase()] === true || s.programs[programIdOf(p)] === true; }
function renewOf(p, today) {
  const en = p.enroll || {}; if (!en.pbp || en.subscription) return null;
  const nm = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const prog = CAT.PROGRAMS.find((x) => nm(x.name) === nm(en.programName));
  const plan = String(en.pbp.plan || ''); const first = CAL.parts(today); const start = `${first.m === 11 ? first.y + 1 : first.y}-${String(first.m === 11 ? 1 : first.m + 2).padStart(2, '0')}-01`;
  const month = CAL.MONTHS_LONG[first.m === 11 ? 0 : first.m + 1];
  const base = { month, start, programName: CAT.display(en.programName || ''), planName: plan };
  if (!prog || en.pbp.bySession) return Object.assign(base, { online: false });
  let pick = null;
  if (prog.id === 'fulltime') pick = /intensive/i.test(plan) ? 'intensive' : /core/i.test(plan) && /month/i.test(plan) ? 'core' : null;
  else { const m = plan.match(/(\d)\s*days?/i); const n = m ? Number(m[1]) : 0; const pl = (prog.plans || []).find((x) => !x.every && Number(x.days) === n); pick = pl ? pl.id : null; }
  const pl = pick ? CAT.plan(prog.id, pick) : null;
  if (!pl) return Object.assign(base, { online: false });
  const days = trainDays(p); const fit = days.length === Number(pl.days) || Number(pl.days) >= (prog.days || []).length;
  return Object.assign(base, { online: true, program: prog.id, plan: pl.id, monthly: pl.monthly || null, days: fit ? (Number(pl.days) >= (prog.days || []).length ? prog.days : days) : [] });
}

/* ── the whole picture for one signed-in parent ── */
async function me(db, stripe, who, opts) {
  opts = opts || {};
  const today = opts.today || CAL.todayET();
  /* Dec 18, 2026 (speed): the settings read and the family look-up start together; they waited one after the other */
  const [inapp, found] = await Promise.all([inAppSettings(db), findPlayers(db, stripe, who.email)]); const { players, customers } = found;
  /* Nov 22, 2026 (speed): everything below used to wait in a line, Stripe included. Each piece now starts at once and is collected
     where it is used; `held` keeps a failure until then, so what a failure does is unchanged. */
  const held = (pr) => { const q = Promise.resolve(pr).then((v) => ({ v }), (e) => ({ e })); return async () => { const r = await q; if (r.e) throw r.e; return r.v; }; };
  const attH = held(attendance(db, players, today)); const stH = held(db.doc('backend/state').get()); const ownH = held(require('./coachcal').familyList(db, players.map((p) => p.id), today));
  const billH = held(billing(stripe, customers, today)); const reqH = held(db.collection('familyRequests').where('email', '==', who.email).get());
  const newsH = held(require('./news').forFamily(db, players.map((p) => p.group), today, players)); const accH = held(accountOf(db, who, players, customers)); const waysH = held(waysOf(db, players));
  const perH = {}; players.forEach((p) => { perH[p.id] = { days: held(daysOf(db, p.id, today)), people: held(peopleOf(db, p.id)), reports: held(reports(db, p.id)), credits: held(creditsOf(db, p.id)), pack: held(packOf(db, p, today)) }; });   // Dec 18: credits and the package count start with the rest (they were read child by child, in a line)
  const att = await attH();
  /* the privates booked for these players, from today on (Nov 19, 2026): the calendar marks them, the schedule lists them */
  const tp = CAL.parts(today); const monthEnd = CAL.addDays(`${tp.m === 11 ? tp.y + 1 : tp.y}-${String(((tp.m + 1) % 12) + 1).padStart(2, '0')}-01`, -1);   // the last day a make-up of this month can be used
  let privates = [];
  try { const st = (await stH()); const list = st.exists ? ((st.data() || {}).privates || []) : []; const mine = new Set(players.map((p) => p.id));
    const hm = (v) => { const h = Math.floor(Number(v)); const m = Math.round((Number(v) - h) * 60); return `${((h + 11) % 12) + 1}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`; };
    privates = (Array.isArray(list) ? list : []).filter((x) => x && mine.has(x.pid) && isDate(x.date) && x.date >= today).map((x) => ({ pid: x.pid, date: x.date, start: Number(x.start), time: Number.isFinite(Number(x.start)) ? hm(x.start) : '', coach: firstName(x.coach) })).sort((a, b) => CAL.cmp(a.date, b.date)); } catch (e) { privates = []; }
  const out = [];
  try { const own = await ownH(); own.forEach((o) => { if (!privates.some((x) => x.pid === o.pid && x.date === o.date && x.start === o.start)) privates.push(o); }); } catch (e) { /* the desk's privates still show */ }
  const closed = []; for (let d = today, i = 0; i <= AHEAD; i++, d = CAL.addDays(d, 1)) { const w = CAL.dow(d); if (w && !isOpen(d)) closed.push(d); }   // weekdays with no training (a break): the calendar greys them
  for (const p of players) {
    const en = p.enroll || {};
    const prog = en.program ? CAT.program(en.program) : null;
    const dz = await perH[p.id].days();
    const crs = await perH[p.id].credits(); const dzc = countable(p, dz, crs);
    out.push({
      id: p.id, name: p.name, shortName: ROSTER.shortName(p.name), level: (() => { try { return require('./placement').levelLabel(String(p.group || ''), p.tier) || ''; } catch (e) { return ''; } })(),   /* R-024 / R-049 (Dec 18, 2026): the level in words a family reads, "Orange ball", "Level B" */ camp: (() => { try { const c = (CAT.campsComing(today) || [])[0]; if (!c) return ''; const dob = String(p.dob || (p.enroll && p.enroll.dob) || ''); const age = /^\d{4}-\d{2}-\d{2}$/.test(dob) ? Math.floor((Date.parse(today) - Date.parse(dob)) / (365.25 * 864e5)) : 0; /* F-128 (Dec 21, 2026): a child in a 10 & Under program with no group on file still gets the U-10 camp, not the list of every camp */ const en9 = p.enroll || {}; const g9 = p.group || (/^(u10|tots|u8|u4)|10 ?(&|and) ?under|\bU ?(8|10)\b|4 ?& ?under/i.test([en9.program, en9.programShort, en9.programName].filter(Boolean).join(' ')) ? 'u10' : ''); return CAT.campFor(g9, c.ids, age); } catch (e) { return ''; } })(), group: p.group || '', groupLabel: ROSTER.GROUP_LABEL[p.group] || (p.sport === 'soccer' ? 'Soccer' : p.sport === 'fitness' ? 'Fitness' : ''),
      coach: firstName(p.coach), coach2: firstName(p.coach2), coaches: coachesOf(p).map((c) => ({ key: c.key, name: c.name })), status: p.status || 'active', source: p.source || '',
      startHeld: p.startHeld === true,   /* a new family: paid, the signed waiver is not in yet (lib/onboarding.js) */
      renew: billedInApp(inapp, p, who.email) ? renewOf(p, today) : null,
      enroll: en.program || en.subscription || en.programName || (Array.isArray(en.days) && en.days.length) ? {   // a player brought over from Play by Point has days and a program name, no plan here yet
        planDays: prog ? (prog.plans || []).filter((x) => !x.legacy && !x.every && Number(x.days) > 0 && Number(x.days) < (prog.days || []).length + 1 && /day/i.test(String(x.label || '') + String(x.sub || ''))).map((x) => ({ days: Number(x.days), monthly: x.monthly, label: x.label })) : [], planMonthly: (() => { const pl = prog && en.plan ? CAT.plan(en.program, en.plan) : null; return pl ? pl.monthly : null; })(), progDays: prog ? (prog.days || []) : [],
        program: en.program || '', time: (en.pbp && en.pbp.time) || en.time || (prog && prog.time) || '', times: require('./coachcal').timesByDay(en), programName: CAT.display(en.programName || (prog ? prog.name : '')), programShort: require('./program').idOf(p) ? require('./program').labelOf(p) : CAT.display(en.programShort || ''), /* F-124: the same word coaches and Admin read: U8, not '10 & Under' */ plan: en.plan || '', planLabel: en.planLabel || '', days: Array.isArray(en.days) ? en.days : [], start: en.start || '', monthly: en.monthly || null, status: en.status || '', hold: !!en.hold, holdReason: en.holdReason || '', endsOn: en.endsOn || null, next: en.next || null, subscription: en.subscription || '' } : null,
      purchases: (Array.isArray(p.purchases) ? p.purchases : []).slice(-10).reverse().map((x) => ({ at: x.at, label: x.label, cents: x.cents, kind: x.kind, sessions: x.sessions || 0, hours: x.hours || 0 })),
      attendance: att[p.id],
      flex: isFlex(p), pack: await perH[p.id].pack(), week: menuOf(p).length ? (() => { const w = weekFor(p, today, opts && opts.hour != null ? Number(opts.hour) : (opts && opts.today ? 0 : hourET())); return { monday: w.monday, open: w.open, days: weekDays(p, w), booked: dz.filter((x) => x.kind === 'book' && x.date >= w.monday && x.date <= w.days[5]).reduce((n, x) => n + (x.sessions || []).length, 0) }; })() : null, sessions: menuOf(p), people: await perH[p.id].people(),
      days: dz, noMakeup: everyDay(p), makeupsLeft: makeupsLeft(dzc, everyDay(p) ? 0 : att[p.id] && att[p.id].missed, today.slice(0, 7)), makeupsUntil: monthEnd, makeupsByMonth: makeupMonths(dzc, everyDay(p) ? 0 : att[p.id] && att[p.id].missed, today), creditsGiven: crs.filter((c) => c.date.slice(0, 7) >= today.slice(0, 7)).map((c) => ({ date: c.date, src: c.src })), expired: (() => { const pm = CAL.addDays(today.slice(0, 7) + '-01', -1).slice(0, 7); const n = makeupsLeft(dzc, 0, pm); return n > 0 ? { month: pm, n } : null; })(), privates: privates.filter((x) => x.pid === p.id).map((x) => ({ date: x.date, time: x.time, coach: x.coach, id: x.own ? x.id : '', ref: x.ref || '', kind: x.kind || '', court: x.court || '' })).sort((a, b) => String(a.date).localeCompare(String(b.date))), openDays: openDays(p), closed,
      reports: await perH[p.id].reports()
    });
  }
  const bill = await billH();
  let requests = [];
  try { requests = (await reqH()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 10).map((r) => ({ id: r.id, kind: r.kind, kindLabel: REQUEST_KINDS[r.kind] || r.kind, player: r.playerName || '', playerId: r.player || '', text: r.text, when: r.when || '', at: r.at, state: r.state || 'open', status: (r.state || 'open') !== 'open' ? 'done' : r.status === 'approved' ? 'approved' : 'received', reply: r.reply || '' })); } catch (e) { requests = []; }
  let news = []; try { news = await newsH(); } catch (e) { news = []; }
  let breaks = []; try { breaks = breaksAhead(today); } catch (e) { breaks = []; }
  return { news, breaks, camps: CAT.campsComing ? CAT.campsComing(today) : [], account: await accH(), ways: await waysH(), today, makeupBy: cutoffWords(), creditFrom: creditFrom(today, opts.hour != null ? Number(opts.hour) : (opts.today ? 0 : hourET())), email: who.email, name: await (async () => { /* F-38: the signed-in person's own name: their sign-in, then the name the family keeps for this e-mail, then their own Stripe record; never the cardholder of another e-mail */ if (who.name) return who.name; try { const me = ((await accH()).emails || []).find((e) => e.me); if (me && me.name) return me.name; } catch (e) { /* next */ } const own = bill.customers.find((c) => String(c.email || '').toLowerCase() === String(who.email || '').toLowerCase()); return (own && own.name) || ''; })(), players: out, billing: bill, requests, frontDesk: NOTIFY.FRONT_DESK, enrollUrl: ROSTER.SITE + '/enroll', known: out.length > 0 || bill.customers.length > 0 };
}

/* ── enrolling while signed in (F-100, Dec 16, 2026) ──
   The enrollment page asks this when the parent is already signed in, so nobody types the family again: the account holder's
   name, e-mail and phone, the players already on the account with their date of birth, and which of them has a monthly plan
   running. `sibling` is the percentage the next child's monthly plan gets (R-094), 0 when no plan is running or the discount
   is off. The e-mail is the one the bills are kept under, so the checkout finds the same account and the same discount.
   Only the family's own players, read with its own sign-in. */
const RUNNING_PLAN = ['active', 'trialing', 'past_due'];
async function enrollInfo(db, stripe, who, opts) {
  opts = opts || {};
  const { players, customers } = await findPlayers(db, stripe, who.email);
  const main = customers[0] || null;
  const list = [];
  let phone = (main && main.phone) || ''; let guardian = '';
  for (const p of players) {
    if (p.status === 'finished') continue;
    let c = {}; try { const d = await db.doc(`players/${p.id}/private/contact`).get(); c = d.exists ? (d.data() || {}) : {}; } catch (e) { c = {}; }
    if (!phone && c.phone) phone = String(c.phone); if (!guardian && c.guardian) guardian = String(c.guardian);
    const w = String(p.name || '').trim().split(/\s+/);
    list.push({ id: p.id, name: String(p.name || '').trim(), first: w[0] || '', last: w.slice(1).join(' '), dob: /^\d{4}-\d{2}-\d{2}$/.test(String(c.dob || '')) ? String(c.dob) : '', plan: false });
  }
  let running = [];
  try { const bill = await billing(stripe, customers, opts.today || CAL.todayET()); running = (bill.subscriptions || []).filter((x) => RUNNING_PLAN.includes(x.status) && x.player).map((x) => String(x.player).trim().toLowerCase()); } catch (e) { running = []; }
  list.forEach((x) => { x.plan = running.includes(x.name.toLowerCase()); });
  const pct = Number(opts.siblingPercent) || 0;
  /* The parent's own name (F-100, Dec 16, 2026): the profile first, as Home greets them and the invoice names them; the name Stripe holds is the
     cardholder's (the test family showed "Lorenzo Cava") and is only the last resort. */
  return { parent: { name: S.clean(opts.profileName || who.name || guardian || (main && main.name) || '', 100), email: (main && main.email) || who.email, phone }, players: list, running, sibling: running.length && pct > 0 && pct < 100 ? pct : 0, card: customers.some((c) => c.hasCard) };
}

/* ── the family's Stripe account page (card, invoices, receipts) ── */
async function portal(stripe, who, db) {
  const { customers, players } = await findPlayers(db, stripe, who.email);
  let c = customers[0];
  /* Nov 19, 2026: a family brought over from Play by Point has no payment account here yet. Saving a card makes one (a name and
     an e-mail at Stripe; nothing is charged), so the card is there when the family renews. */
  if (!c && stripe && players.length) { const made = await S.findOrCreateCustomer(stripe, { email: who.email, name: who.name || '', by: 'client-account' }); c = made && { id: made.id }; }
  if (!c) throw S.err(404, 'customer', 'We do not have a payment account under this e-mail yet. Enroll a player first, or text the front desk at ' + NOTIFY.FRONT_DESK + '.');
  return { url: await S.portalUrl(stripe, c.id, ROSTER.SITE + '/family') };
}

/* ── a request to the front desk: filed, and posted to the desk channel ── */
async function request(db, who, body, players) {
  const kind = REQUEST_KINDS[body.kind] ? body.kind : 'message';
  const text = S.clean(body.text, 600);
  if (!text) throw S.err(400, 'text', 'Tell us what you need.');
  const when = S.clean(body.when, 80);
  const pid = S.clean(body.player, 60);
  const p = (players || []).find((x) => x.id === pid) || null;
  if (['pause', 'cancel', 'days', 'program'].includes(kind)) {
    if (!p) throw S.err(400, 'player', 'Which player is this for?');
    let open = []; try { open = (await db.collection('familyRequests').where('email', '==', who.email).get()).docs.map((d) => d.data() || {}).filter((r) => (r.state || 'open') === 'open' && r.kind === kind && r.player === p.id); } catch (e) { open = []; }
    if (open.length) throw S.err(409, 'open', `A request to ${kind === 'days' ? 'change the days' : kind === 'program' ? 'change the program or plan' : kind + ' the plan'} for ${ROSTER.shortName(p.name)} is already with Admin. Its status is under Requests.`);
  }
  const doc = { email: who.email, name: S.clean(body.name, 80) || who.name || '', phone: S.clean(body.phone, 30), kind, player: p ? p.id : '', playerName: p ? p.name : '', text, when, at: Date.now(), state: 'open', status: 'received', source: 'family' };
  const ref = await db.collection('familyRequests').add(doc);
  const lines = [`*Family request — ${REQUEST_KINDS[kind]}*${p ? ' — ' + p.name : ''}`, `From ${doc.name || who.email}${doc.phone ? ' · ' + doc.phone : ''} · ${who.email}`, when ? `When: ${when}` : '', text, `Reply from the backend (Front desk → Family requests) or by text.`].filter(Boolean);
  await NOTIFY.slack(db, 'desk', lines[0], lines.slice(1));
  return { ok: true, id: ref.id, kind, kindLabel: REQUEST_KINDS[kind] };
}

/* The customized program (owner, Dec 16, 2026): for an ITF Pro or high-level player who needs a different schedule and a price
   the academy sets for them. "Just write us, and then we'll get back to you. They'll talk to the director of the program and create
   a plan." From the enrollment page, under ITF Pro, signed in or not: who is asking and how to reach them, filed with the family
   requests. Nothing is sold and no price is shown; the price is made by the academy afterwards. */
const isMail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v || ''));
async function customRequest(db, body) {
  if (S.clean(body.website, 80)) return { ok: true };                                   // a box people never see: only a robot fills it
  const name = S.clean(body.name, 80), email = String(S.clean(body.email, 120)).toLowerCase(), phone = S.clean(body.phone, 30), player = S.clean(body.player, 80), note = S.clean(body.note, 600);
  if (!name) throw S.err(400, 'name', 'Tell us your name.');
  if (!isMail(email)) throw S.err(400, 'email', 'A valid e-mail, so we can write back.');
  if (String(phone).replace(/\D/g, '').length < 7) throw S.err(400, 'phone', 'A phone number, so a coach can reach you.');
  const text = `ITF Pro: asks for a customized program and to talk with the director of the program.${player ? ' Player: ' + player + '.' : ''}${note ? ' ' + note : ''}`;
  const doc = { email, name, phone, kind: 'custom', player: '', playerName: player, text, when: '', at: Date.now(), state: 'open', source: 'enroll' };
  const ref = await db.collection('familyRequests').add(doc);
  try { await NOTIFY.slack(db, 'desk', `*ITF Pro — customized program*${player ? ' — ' + player : ''}`, [`From ${name} · ${phone} · ${email}`, note, 'Set a time with the director of the program, who builds the plan and the price with them. Reply from the backend (Front desk → Family requests) or by text.'].filter(Boolean)); } catch (e) { /* the request is on file either way */ }
  return { ok: true, id: ref.id };
}

module.exports = { isOpenDay: isOpen, inTimeToBook, weekFor, capacityOf, idsByParent, forgetParents, packOf, weekReminders, inAppSettings, billedInApp, programIdOf, creditsOf, grantCredit, creditReminders, packReminders, countable, monthEndOf: (m) => monthEnd(m), enrollInfo, customRequest, account, accountOf, people, SESSION_MENU, requireFamily, findPlayers, attendance, reports, reportOf, billing, me, portal, request, days, daysOf, everyDay, creditFrom, inTimeToCancel, makeupsLeft, makeupMonths, breaksAhead, chat, message, coachesOf, REQUEST_KINDS, TITLES };
