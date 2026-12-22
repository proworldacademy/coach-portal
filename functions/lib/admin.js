/* The staff side: who may call the admin API (the same rule as the site — owners by account id, or an active staff record that
   holds the backend page), what may change money (owners, administrators and whoever holds the Billing page), and what it
   answers (every family's plan, status and open balance, straight from Stripe). */
'use strict';
const admin = require('firebase-admin');
const CAL = require('./calendar');
const CAT = require('./catalog');
const S = require('./stripe');

const OWNERS = ['PDKJkouns6g6zA1jrABJijEr3oq2', 'OLWbZu29WVUWUbN8W9HdPpOZgmj2'];   // the same owner ids as firestore.rules. Nov 16: Lorenzo's sign-in is an owner again; he tests the coach side with "View as"
if (!require('firebase-admin/app').getApps().length) require('firebase-admin/app').initializeApp();

async function requireStaff(req) {
  const h = String(req.headers.authorization || '');
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) throw S.err(401, 'signin', 'Sign in to the backend first.');
  let decoded;
  try { decoded = await require('./token').verify(token); } catch (e) { throw S.err(401, 'token', 'Your sign-in has expired — reload the page.'); }
  const email = String(decoded.email || '').toLowerCase();
  const verified = decoded.email_verified === true && decoded.firebase && ['google.com', 'password'].includes(decoded.firebase.sign_in_provider);   // e-mail + password since Nov 4 (an account an owner set up is verified); Google still works
  if (!verified) throw S.err(403, 'provider', 'Sign in with the e-mail and password the academy set up for you.');
  if (OWNERS.includes(decoded.uid)) return { uid: decoded.uid, email, name: decoded.name || email, firstName: String(decoded.name || '').split(' ')[0], role: 'owner', owner: true, admin: true, director: true, billing: true, texting: true, deskLine: true, viewFamilies: true };
  const doc = await require('firebase-admin/firestore').getFirestore().doc('staff/' + email).get();
  const rec = doc.exists ? doc.data() : null;
  const active = !!(rec && rec.active === true);
  const pages = rec && Array.isArray(rec.pages) ? rec.pages : ['coach-portal', 'tryouts'];
  const hasBackend = pages.includes('backend') || pages.some((p) => /^be-/.test(p));
  if (!active || !(rec.owner === true || hasBackend)) throw S.err(403, 'access', 'Your access does not include the backend.');
  const isAdmin = rec.owner === true || rec.role === 'admin';
  const role = String(rec.role || '').toLowerCase();
  const name = rec.name || decoded.name || email;
  // money moves only for owners, administrators and people with the Billing page ticked on the Dashboard;
  // texts to families go out from the same people plus the front desk (role 'desk') — coaches only read the history of their groups
  const isDirector = isAdmin || role === 'director';   // a tennis director (Oct 24): Messages, Courts, coach assignments, who has access
  return { uid: decoded.uid, email, name, firstName: String(name).split(' ')[0], role, owner: rec.owner === true, admin: isAdmin, director: isDirector, billing: isAdmin || pages.includes('billing'), texting: isDirector || role === 'desk' || pages.includes('billing'), deskLine: rec.owner === true || role === 'desk' || pages.includes('billing'),
    /* Antonio, Dec 21, 2026: a family's real page opens for the owners, and for an administrator only when an owner switched it on for that person
       (the tick 'Open a family's page'). Never for a coach, a director or the front desk, whatever is ticked. Read only for an administrator. */
    viewFamilies: rec.owner === true || (role === 'admin' && pages.includes('view-families')) };   // Nov 17 (Antonio): the academy line's Messages are the owners' and the front desk's (deskLine). A director may still send a group text and sees only what they sent; a coach texts from Contact, on their own number, and has no Messages tab
}
/* The Coach Portal's own routes (Nov 4, 2026 — texting a family from the portal): anyone active on the staff list who holds the
   portal, owners included. Returns who they are as the portal knows them — the name on player records (coachAs or the first name)
   decides which players are theirs; directors, administrators and owners reach every player. */
async function requireCoach(req) {
  const h = String(req.headers.authorization || '');
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) throw S.err(401, 'signin', 'Sign in to the portal first.');
  let decoded;
  try { decoded = await require('./token').verify(token); } catch (e) { throw S.err(401, 'token', 'Your sign-in has expired — reload the page.'); }
  const email = String(decoded.email || '').toLowerCase();
  const verified = decoded.email_verified === true && decoded.firebase && ['google.com', 'password'].includes(decoded.firebase.sign_in_provider);   // e-mail + password since Nov 4 (an account an owner set up is verified); Google still works
  if (!verified) throw S.err(403, 'provider', 'Sign in with the e-mail and password the academy set up for you.');
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
  const first = (n) => String(n || '').trim().split(/\s+/)[0] || '';
  /* View as (Nov 16, 2026): an owner looking at the portal the way one person on the team sees it sends that person's e-mail in
     X-View-As. The answer is then scoped as it would be for that person, and marked `viewing`: index.js lets a viewing owner read and
     nothing else. Anyone who is not an owner sending the header is answered as themselves. */
  const asEmail = String(req.headers['x-view-as'] || '').trim().toLowerCase();
  const viewing = OWNERS.includes(decoded.uid) && asEmail && asEmail !== email && !asEmail.includes('/');
  if (OWNERS.includes(decoded.uid) && !viewing) { const name = decoded.name || email; return { uid: decoded.uid, email, name, firstName: first(name), coachAs: '', keys: [fold(first(name))].filter(Boolean), role: 'owner', owner: true, admin: true, director: true, canReadChats: true }; }
  const doc = await require('firebase-admin/firestore').getFirestore().doc('staff/' + (viewing ? asEmail : email)).get();
  const rec = doc.exists ? doc.data() : null;
  if (viewing) {
    if (!rec || rec.active !== true) throw S.err(403, 'access', 'That person has no access to the Coach Portal.');
    const pg = Array.isArray(rec.pages) ? rec.pages : ['coach-portal', 'tryouts'];
    if (!(pg.includes('coach-portal') || pg.includes('backend'))) throw S.err(403, 'access', 'That person has no access to the Coach Portal.');
    const adm = rec.role === 'admin'; const rl = String(rec.role || 'coach').toLowerCase(); const nm = rec.name || asEmail;
    return { uid: decoded.uid, email: asEmail, name: nm, firstName: first(nm), coachAs: String(rec.coachAs || ''), justcallNumber: String(rec.justcallNumber || ''), keys: [rec.coachAs, first(nm)].map(fold).filter(Boolean), role: rl, owner: false, admin: adm, director: adm || rl === 'director', viewing: true, realEmail: email };
  }
  const active = !!(rec && rec.active === true);
  const pages = rec && Array.isArray(rec.pages) ? rec.pages : ['coach-portal', 'tryouts'];
  if (!active || !(rec.owner === true || pages.includes('coach-portal') || pages.includes('backend'))) throw S.err(403, 'access', 'Your access does not include the Coach Portal.');
  const isAdmin = rec.owner === true || rec.role === 'admin'; const role = String(rec.role || 'coach').toLowerCase();
  const name = rec.name || decoded.name || email;
  /* Who may read the coaches' one-to-one chats with families (owner, Dec 19, 2026: "directors, owners, and admins ... make it individual,
     where we can toggle on and off, from the owner side"). Owners and directors: always. An administrator: yes unless an owner
     switched that person off. The front desk: no unless an owner switched that person on. Reading only, as before. */
  let canReadChats = rec.owner === true || role === 'director';
  if (!canReadChats && (role === 'admin' || role === 'desk')) canReadChats = mayReadChats(role, await chatReaders(require('firebase-admin/firestore').getFirestore()), email);
  return { uid: decoded.uid, email, name, firstName: first(name), coachAs: String(rec.coachAs || ''), justcallNumber: String(rec.justcallNumber || ''), keys: [rec.coachAs, first(name)].map(fold).filter(Boolean), role, owner: rec.owner === true, admin: isAdmin, director: isAdmin || role === 'director', canReadChats };
}
/* the owners' switches, one per person: settings/chatReaders { people: { '<e-mail>': true | false } }; written by the engine only */
async function chatReaders(db) { try { const s = await db.doc('settings/chatReaders').get(); return (s.exists && (s.data() || {}).people) || {}; } catch (e) { return {}; } }
/* pure: the rule for one person */
function mayReadChats(role, people, email) { const v = (people || {})[String(email || '').toLowerCase()]; return role === 'owner' || role === 'director' ? true : role === 'admin' ? v !== false : role === 'desk' ? v === true : false; }
async function setChatReader(db, who, body) {
  if (!who || !who.owner || who.viewing) throw S.err(403, 'owner', 'Only an owner decides who reads the coaches\' chats.');
  const email = String((body && body.email) || '').trim().toLowerCase(); if (!email || email.includes('/')) throw S.err(400, 'email', 'Who?');
  const d = await db.doc('staff/' + email).get(); const rec = d.exists ? d.data() : null; const role = String((rec && rec.role) || 'coach').toLowerCase();
  if (!rec || rec.owner === true || !['admin', 'desk'].includes(role)) throw S.err(400, 'role', 'The switch is for administrators and the front desk. Directors and owners always read; coaches read their own.');
  const on = body.on === true; await db.doc('settings/chatReaders').set({ people: { [email]: on }, at: Date.now(), by: who.email }, { merge: true });
  return { ok: true, email, on };
}
/* for the owners' screen: every administrator and front desk login, and where the switch stands */
async function chatReaderList(db, who) {
  if (!who || !who.owner) throw S.err(403, 'owner', 'Owners only.');
  const people = await chatReaders(db); const staff = (await db.collection('staff').get()).docs.map((x) => Object.assign({ id: x.id }, x.data() || {}));
  return { people: staff.filter((s) => s.active === true && s.owner !== true && ['admin', 'desk'].includes(String(s.role || '').toLowerCase())).map((s) => ({ email: s.id, name: s.name || s.id, role: s.role, on: mayReadChats(s.role, people, s.id) })).sort((a, b) => a.name.localeCompare(b.name)) };
}
/* for the Messages page: may I read the coaches' chats, and which coaches */
async function readable(db, who) {
  if (!who || !who.canReadChats || who.viewing) return { can: false, coaches: [] };
  const staff = (await db.collection('staff').get()).docs.map((x) => Object.assign({ id: x.id }, x.data() || {}));
  return { can: true, coaches: staff.filter((r) => r.active === true && r.owner !== true && !['admin', 'director', 'desk'].includes(String(r.role || '').toLowerCase()) && (!Array.isArray(r.pages) || r.pages.includes('coach-portal')) && r.id !== who.email).map((r) => ({ id: r.id, name: r.name || r.id })).sort((a, b) => a.name.localeCompare(b.name)) };
}
/* A director reads one coach's chats (Nov 17, 2026 — Antonio: "click on a coach, and on that coach see the messages"). The answer is
   that coach's own view, marked `viewing`, which index.js lets read and nothing else. A director may read a coach, not another
   director, the front desk or an owner; an owner may read anyone on the Coach Portal. */
async function readAs(who, asEmail) {
  const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase(); const first = (n) => String(n || '').trim().split(/\s+/)[0] || '';
  const email = String(asEmail || '').trim().toLowerCase();
  const may = who && (who.canReadChats === undefined ? who.director : who.canReadChats);   // canReadChats: the owners' switch per person (Dec 19); a caller without it is judged as before
  if (!may || !email || email.includes('/')) throw S.err(403, 'director', 'Reading a coach\'s chats is for the directors, the owners and the people an owner switched on.');
  const doc = await require('firebase-admin/firestore').getFirestore().doc('staff/' + email).get(); const rec = doc.exists ? doc.data() : null;
  const pg = rec && Array.isArray(rec.pages) ? rec.pages : ['coach-portal', 'tryouts']; const rl = String((rec && rec.role) || 'coach').toLowerCase();
  if (!rec || rec.active !== true || rec.owner === true || !pg.includes('coach-portal')) throw S.err(404, 'coach', 'That coach is not on the Coach Portal.');
  if (!who.owner && (rl === 'admin' || rl === 'director' || rl === 'desk')) throw S.err(403, 'coach', 'A director reads the coaches\' chats, not another director\'s or the front desk\'s.');
  const nm = rec.name || email;
  return { uid: who.uid, email, name: nm, firstName: first(nm), coachAs: String(rec.coachAs || ''), justcallNumber: String(rec.justcallNumber || ''), keys: [rec.coachAs, first(nm)].map(fold).filter(Boolean), role: rl, owner: false, admin: false, director: false, viewing: true, realEmail: who.email };
}
/* The team's messaging (Nov 15, 2026): anyone active on the staff list, whatever pages they hold, and the owners. */
async function requireTeam(req) {
  const h = String(req.headers.authorization || '');
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) throw S.err(401, 'signin', 'Sign in first.');
  let decoded;
  try { decoded = await require('./token').verify(token); } catch (e) { throw S.err(401, 'token', 'Your sign-in has expired — reload the page.'); }
  const email = String(decoded.email || '').toLowerCase();
  const verified = decoded.email_verified === true && decoded.firebase && ['google.com', 'password'].includes(decoded.firebase.sign_in_provider);
  if (!verified) throw S.err(403, 'provider', 'Sign in with the e-mail and password the academy set up for you.');
  if (OWNERS.includes(decoded.uid)) return { uid: decoded.uid, email, name: decoded.name || email, role: 'owner', owner: true };
  const doc = await require('firebase-admin/firestore').getFirestore().doc('staff/' + email).get();
  const rec = doc.exists ? doc.data() : null;
  if (!rec || rec.active !== true) throw S.err(403, 'access', 'The Locker Room is for the people on the team list.');
  return { uid: decoded.uid, email, name: rec.name || decoded.name || email, role: String(rec.role || '').toLowerCase(), owner: rec.owner === true };
}
function requireBilling(who) { if (!who || !who.billing) throw S.err(403, 'billing', 'Live billing actions (hold, cancel, charge, account links) need the Billing page — ask an owner to tick it for you.'); }

function planOf(sub) {
  const item = sub.items && sub.items.data && sub.items.data[0]; const price = item && item.price;
  const lookup = S.planKey(price);
  for (const p of CAT.PROGRAMS) for (const pl of p.plans) if (pl.lookup === lookup) return { program: p, plan: pl, price };
  for (const m of CAT.MEMBERSHIP) if (m.lookup === lookup) return { program: { id: 'membership', short: 'Court membership', name: m.label, qbo: 'Court rentals' }, plan: { id: m.id, label: m.label, monthly: m.price, days: 0 }, price };
  return { program: null, plan: null, price };
}

/* Every subscription (any status) with its family, next charge and the latest invoice. */
async function overview(stripe) {
  const subs = [];
  for await (const sub of stripe.subscriptions.list({ status: 'all', limit: 100, expand: ['data.customer', 'data.latest_invoice', 'data.items.data.price'] })) {
    if (sub.status === 'canceled' && sub.canceled_at && Date.now() / 1000 - sub.canceled_at > 120 * 86400) continue;
    const { program, plan, price } = planOf(sub); const m = sub.metadata || {}; const c = typeof sub.customer === 'object' ? sub.customer : { id: sub.customer };
    const end = S.periodEnd(sub); const nextDate = end ? CAL.dateOfUnixET(end) : null;
    let nextCents = null; if (plan && nextDate && sub.status !== 'canceled' && !sub.cancel_at_period_end) { const own = (price && price.unit_amount) || plan.monthly * 100; nextCents = plan.every ? own : CAL.firstChargeCents(own, nextDate, m.start); }   // the family's own price: a family on a replaced price keeps it
    const li = sub.latest_invoice && typeof sub.latest_invoice === 'object' ? sub.latest_invoice : null;
    subs.push({ id: sub.id, session: m.session || null, needsReview: m.needs_review || null, status: sub.status, hold: m.hold === 'true', holdSince: m.hold_since || null, holdBy: m.hold_by || null, holdInvoice: m.hold_invoice || null, cancelAtPeriodEnd: !!sub.cancel_at_period_end, paused: !!sub.pause_collection, renewalWait: m.renewal_wait || '', renewalApproved: m.renewal_approved || '',
      player: m.player || '', playerDob: m.player_dob || '', parent: m.parent || '', parentPhone: m.parent_phone || '', program: program ? program.short : (m.program || '—'), programId: program ? program.id : m.program || '', plan: plan ? plan.label : (m.plan_label || (price ? '$' + price.unit_amount / 100 : '—')), days: (m.days || '').split(',').filter(Boolean), monthly: plan ? plan.monthly : price ? price.unit_amount / 100 : null, cycle: plan ? CAT.cycleWord(plan) : 'a month', test: !!(program && program.hidden), qbo: program ? program.qbo : '',
      start: m.start || CAL.dateOfUnixET(sub.created), created: CAL.dateOfUnixET(sub.created), next: nextDate ? { date: nextDate, cents: nextCents } : null,
      customer: { id: c.id, name: c.name || '', email: c.email || '', phone: c.phone || '' },
      latestInvoice: li ? { id: li.id, status: li.status, amountDue: li.amount_due, amountPaid: li.amount_paid, total: li.total, created: CAL.dateOfUnixET(li.created), url: li.hosted_invoice_url || null, lateFee: (li.metadata || {}).late_fee || null } : null });
  }
  const open = [];
  for await (const inv of stripe.invoices.list({ status: 'open', limit: 100, expand: ['data.customer'] })) {
    const c = typeof inv.customer === 'object' ? inv.customer : { id: inv.customer };
    open.push({ id: inv.id, created: CAL.dateOfUnixET(inv.created), amountDue: inv.amount_due, description: inv.description || (inv.lines && inv.lines.data[0] && inv.lines.data[0].description) || '', kind: (inv.metadata || {}).kind || (S.invoiceSubscription(inv) ? 'tuition' : 'one-off'), subscription: S.invoiceSubscription(inv), url: inv.hosted_invoice_url || null, customer: { id: c.id, name: c.name || '', email: c.email || '' }, player: (inv.metadata || {}).player || '' });
  }
  // Paid start months (last 30 days) whose plan does not exist yet — the family never reached the thank-you page and the sweep has not run.
  const pending = [];
  const bySession = new Set(subs.map((s) => s.session).filter(Boolean));
  for await (const cs of stripe.checkout.sessions.list({ status: 'complete', created: { gte: Math.floor(Date.now() / 1000) - 30 * 86400 }, limit: 100 })) {
    if (cs.mode !== 'payment' || !cs.metadata || cs.metadata.kind !== 'program' || cs.payment_status !== 'paid' || bySession.has(cs.id)) continue;
    const m = cs.metadata; const prog = CAT.program(m.program);
    pending.push({ session: cs.id, player: m.player || '', program: prog ? prog.short : m.program, plan: m.plan_label || m.plan, start: m.start, paid: cs.amount_total || 0, created: CAL.dateOfUnixET(cs.created), customer: S.customerId(cs.customer) });
  }
  subs.sort((a, b) => (a.player || '').localeCompare(b.player || ''));
  const active = subs.filter((s) => ['active', 'past_due', 'trialing'].includes(s.status));
  return { at: new Date().toISOString(), today: CAL.todayET(), pending, counts: { subscriptions: active.length, onHold: active.filter((s) => s.hold).length, pastDue: subs.filter((s) => s.status === 'past_due').length, openInvoices: open.length, openAmount: open.reduce((n, i) => n + (i.amountDue || 0), 0), monthlyRun: active.reduce((n, s) => n + (s.next && s.next.cents ? s.next.cents : 0), 0) }, subscriptions: subs, openInvoices: open };
}

/* Charge the card on file for a one-time line (an unscheduled session flagged by attendance, a court booking, a pack, a camp). */
async function chargeOnFile(stripe, body, who) {
  const customer = S.clean(body.customer, 60); if (!/^cus_/.test(customer)) throw S.err(400, 'customer', 'A customer id is required.');
  const { line, price } = await S.oneTimeLine(stripe, S.clean(body.lookup, 80));
  const qty = Math.max(1, Math.min(20, parseInt(body.qty, 10) || 1));
  const description = S.clean(body.description, 200) || line.label;
  const inv = await stripe.invoices.create({ customer, collection_method: 'charge_automatically', auto_advance: true, pending_invoice_items_behavior: 'exclude', description, metadata: Object.assign({ kind: line.kind, lookup: line.lookup, player: S.clean(body.player, 80), by: who.email, qbo_class: line.qbo || '' }, require('./qb').forLines([line], { when: require('./calendar').todayET(), child: S.clean(body.player, 80) })) });
  await stripe.invoiceItems.create({ customer, invoice: inv.id, price: price.id, quantity: qty, description, metadata: { kind: line.kind, lookup: line.lookup } });
  const fin = await stripe.invoices.finalizeInvoice(inv.id);
  let paid = false, error = null;
  try { const p = await stripe.invoices.pay(fin.id); paid = p.status === 'paid'; } catch (e) { error = e.message; }
  return { invoice: fin.id, paid, error, url: fin.hosted_invoice_url, amount: fin.amount_due, label: line.label, kind: line.kind, lookup: line.lookup, qty, sessions: (line.sessions || 0) * qty, hours: (line.hours || 0) * qty };
}

/* The marketing side (Oct 28): owners, administrators and anyone whose access holds the Marketing page — the idea engine is theirs. */
async function requireMarketing(req) {
  const h = String(req.headers.authorization || '');
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) throw S.err(401, 'signin', 'Sign in first.');
  let decoded;
  try { decoded = await require('./token').verify(token); } catch (e) { throw S.err(401, 'token', 'Your sign-in has expired — reload the page.'); }
  const email = String(decoded.email || '').toLowerCase();
  const verified = decoded.email_verified === true && decoded.firebase && ['google.com', 'password'].includes(decoded.firebase.sign_in_provider);   // e-mail + password since Nov 4 (an account an owner set up is verified); Google still works
  if (!verified) throw S.err(403, 'provider', 'Sign in with the e-mail and password the academy set up for you.');
  if (OWNERS.includes(decoded.uid)) return { uid: decoded.uid, email, name: decoded.name || email, owner: true, admin: true, marketing: true };
  const doc = await require('firebase-admin/firestore').getFirestore().doc('staff/' + email).get();
  const rec = doc.exists ? doc.data() : null;
  const pages = rec && Array.isArray(rec.pages) ? rec.pages : [];
  const ok = !!(rec && rec.active === true && (rec.owner === true || rec.role === 'admin' || pages.includes('mkt')));
  if (!ok) throw S.err(403, 'access', 'Your access does not include Marketing.');
  return { uid: decoded.uid, email, name: rec.name || decoded.name || email, owner: rec.owner === true, admin: rec.owner === true || rec.role === 'admin', marketing: true };
}

module.exports = { chatReaders, mayReadChats, setChatReader, chatReaderList, readable, OWNERS, requireStaff, requireCoach, requireTeam, requireMarketing, requireBilling, overview, chargeOnFile, planOf, readAs };
