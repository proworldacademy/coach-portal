/* Pause my account · Delete my account (Antonio, Dec 30, 2026; Apple asks for the second one).
   Pause keeps everything for 5 years, so a returning player goes on where they left off, then it is deleted. Delete closes the account
   at once and removes it seven days later, so a mistake can be taken back. Neither works while a plan is running or anything is owed
   (Antonio, 1:17 PM: "we still have it until they have no balance"); when Stripe does not answer, the answer is no.

     accountClosings/<e-mail> { state: 'paused' | 'deleting' | 'running', at, on | until, players: [{ id, name, was }], ... }   engine only

   What Delete removes: the profile, the players that are this parent's, their contact and medical notes, reports, notes, videos,
   messages, texts, requests, tryouts, the saved cards and the sign-in. What stays: payment records (enrollments, court rentals,
   refunds, the invoices at Stripe), signed waivers (signedWaivers, one line and the file), and attendance and lesson lines without
   the name, because the coaches' hours and pay are counted from them.
   A second parent who deletes leaves the account; the children stay with the parent whose e-mail is the main one. */
'use strict';
const crypto = require('crypto');
const S = require('./stripe');
const CAL = require('./calendar');

const WAIT_DAYS = 7, KEEP_YEARS = 5, NOBODY = 'Former player';
const low = (v) => String(v || '').trim().toLowerCase();
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 40);
const usd = (c) => '$' + (Number(c || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: Number(c || 0) % 100 ? 2 : 0, maximumFractionDigits: 2 });
const nice = (iso) => { try { return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); } catch (e) { return iso; } };
const first = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const RUNNING = ['active', 'trialing', 'past_due', 'unpaid', 'paused'];
const refOf = (db, email) => db.doc('accountClosings/' + low(email));
const ID = /^[A-Za-z0-9_-]{1,80}$/;

async function get(db, email) { const s = await refOf(db, email).get(); return s.exists ? (s.data() || {}) : null; }
function shape(r) { return r ? { state: r.state, on: r.on || '', until: r.until || '', onWords: r.on ? nice(r.on) : '', untilWords: r.until ? nice(r.until) : '', kids: (r.players || []).map((p) => first(p.name)) } : null; }
async function contact(db, pid) { const x = await db.doc(`players/${pid}/private/contact`).get(); return x.exists ? (x.data() || {}) : {}; }
async function rows(q) { return (await q.get()).docs; }

/* Is anything running, owed or booked? Every read here is strict: one that fails stops the whole thing. */
async function check(db, stripe, who, players, deps) {
  const email = low(who.email); const today = (deps && deps.today) || CAL.todayET(); const own = [], shared = [];
  for (const p of players || []) { const m = low((await contact(db, p.id)).email); (!m || m === email ? own : shared).push(p); }
  const blocks = []; const cl = await db.doc('clients/' + email).get(); const people = ((cl.exists && (cl.data() || {}).people) || []).filter((x) => x && ID.test(String(x.id)));
  const ids = own.map((p) => p.id).concat(people.map((x) => x.id)); const nameOf = {}; own.concat(people).forEach((p) => { nameOf[p.id] = p.name; });
  if (!stripe) throw S.err(503, 'stripe', 'We could not check your payments just now. Please try again in a moment.');
  const customers = new Set(); const subs = new Map(); const planned = new Set();
  try {
    for await (const c of stripe.customers.list({ email, limit: 20 })) customers.add(c.id);
    for (const p of own) {   // a family that changed its main e-mail: the payment account is under the old one
      for (const d of await rows(db.collection('enrollments').where('player', '==', p.id))) { const c = (d.data() || {}).customer; if (/^cus_/.test(String(c || ''))) customers.add(c); }
      const sid = String((p.enroll && p.enroll.subscription) || ''); if (!/^sub_/.test(sid)) continue;
      let s = null; try { s = await stripe.subscriptions.retrieve(sid); } catch (e) { if (!(e && (e.code === 'resource_missing' || e.statusCode === 404))) throw e; }
      if (s) { subs.set(s.id, s); planned.add(p.id); const c = typeof s.customer === 'string' ? s.customer : s.customer && s.customer.id; if (c) customers.add(c); }
    }
    for (const c of customers) for await (const s of stripe.subscriptions.list({ customer: c, status: 'all', limit: 100 })) subs.set(s.id, s);
    for (const s of subs.values()) { if (!RUNNING.includes(s.status)) continue; const kid = first((s.metadata || {}).player); const end = s.cancel_at_period_end && S.periodEnd(s) ? CAL.dateOfUnixET(S.periodEnd(s)) : '';
      blocks.push({ k: 'plan', words: end ? `${kid ? kid + "'s plan" : 'Your plan'} ends on ${nice(end)}. You can close the account after that day.` : `${kid ? kid + "'s plan" : 'Your plan'} is still running. Cancel it first.` }); }
    for (const c of customers) for (const status of ['open', 'uncollectible']) for await (const i of stripe.invoices.list({ customer: c, status, limit: 100 })) { const cents = i.amount_remaining != null ? i.amount_remaining : i.amount_due; if (cents > 0) blocks.push({ k: 'balance', cents, url: i.hosted_invoice_url || '', words: `${usd(cents)} is still to be paid${i.description ? ' (' + String(i.description).slice(0, 80) + ')' : ''}.` }); }
  } catch (e) { if (e && e.status) throw e; throw S.err(503, 'stripe', 'We could not check your payments just now. Please try again in a moment.'); }
  for (const p of own) { const en = p.enroll || {}; if (p.status === 'active' && !planned.has(p.id) && (en.pbp || /play ?by ?point/i.test(String(p.source || '')) || (p.pbp && p.pbp.in))) blocks.push({ k: 'training', player: p.id, words: `${first(p.name)} is still training with us. Ask the front desk to end the program first.` }); }
  for (const id of ids) {
    for (const d of await rows(db.collection('familyPrivates').where('player', '==', id))) { const x = d.data() || {}; if (x.status === 'canceled') continue; const st = (x.bill || {}).state;
      if (st === 'paid') continue; if (st === 'owed') blocks.push({ k: 'balance', cents: x.bill.cents || 0, words: `${usd(x.bill.cents)} for the private lesson of ${nice(x.date)} is still to be paid.` });
      else if (x.date >= today) blocks.push({ k: 'booked', words: `A private lesson is booked for ${nice(x.date)}. Cancel it first.` });
      else if (x.date >= CAL.addDays(today, -60)) blocks.push({ k: 'balance', cents: 0, words: `The private lesson of ${nice(x.date)} is not billed yet.` }); }
    for (const d of await rows(db.collection('coachWalkins').where('pid', '==', id))) { const x = d.data() || {}; if (x.billing !== 'dropin' || x.status !== 'to_bill' || (x.pay || {}).state === 'paid') continue; const c = Math.round(Number((x.pay || {}).amount || 0) * 100); blocks.push({ k: 'balance', cents: c, words: `${c ? usd(c) + ' for' : 'A'} drop-in session${x.date ? ' of ' + nice(x.date) : ''} is still to be paid.` }); }
  }
  for (const d of await rows(db.collection('rentals').where('email', '==', email))) { const x = d.data() || {}; if (x.status === 'confirmed' && x.date >= today) blocks.push({ k: 'booked', words: `A court is reserved for ${nice(x.date)}. Cancel it first.` }); }
  { const st = await db.doc('backend/state').get(); for (const c of (st.exists && (st.data() || {}).charges) || []) { if (c && ids.includes(c.pid) && c.status === 'due' && Number(c.amount) > 0) { const n = Math.round(Number(c.amount) * 100); blocks.push({ k: 'balance', cents: n, words: `${usd(n)} is still to be paid${c.item ? ' (' + String(c.item).slice(0, 80) + ')' : ''}.` }); } } }
  return { blocks, own, shared, people, customers: Array.from(customers) };
}

const sign = '\n\nQuestions? Reply to this e-mail or call (561) 403-0008.\n\nProWorld Academy\nIndividually built. Fully connected.';
async function mail(deps, to, subject, text) { try { if (deps.mail) await deps.mail({ to, subject, text: text + sign }); return true; } catch (e) { return false; } }
async function desk(deps, text) { try { if (deps.tellDesk) await deps.tellDesk(text); } catch (e) { /* the record is in accountClosings */ } }

async function close(db, stripe, who, body, players, deps) {
  deps = deps || {}; const email = low(who.email); const what = String((body && body.what) || ''); const now = deps.now ? deps.now() : Date.now(); const today = deps.today || CAL.todayET();
  if (!['pause', 'delete'].includes(what)) throw S.err(400, 'what', 'Pause or delete?');
  if (what === 'delete' && String((body && body.confirm) || '').trim().toUpperCase() !== 'DELETE') throw S.err(400, 'confirm', 'Type DELETE to confirm.');
  if (deps.isTeam && await deps.isTeam(email)) throw S.err(409, 'team', 'This e-mail is also a team login. Ask an owner to close it.');
  const had = await get(db, email); if (had && had.state === 'running') throw S.err(409, 'running', 'This account is being deleted.');
  const c = await check(db, stripe, who, players, deps); if (c.blocks.length) throw S.err(409, 'blocked', c.blocks[0].words);
  const was = new Map(((had && had.players) || []).map((p) => [p.id, p.was])); const list = c.own.map((p) => ({ id: p.id, name: String(p.name || ''), was: was.get(p.id) || String(p.status || 'active') }));
  const others = new Set(); for (const p of c.own) for (const l of (await contact(db, p.id)).logins || []) { const e = low(l && l.email); if (e && e !== email) others.add(e); }
  const y = Number(today.slice(0, 4)) + KEEP_YEARS; const until = y + (today.slice(5) === '02-29' ? '-02-28' : today.slice(4));
  const rec = { state: what === 'pause' ? 'paused' : 'deleting', at: now, name: String(who.name || ''), players: list, people: c.people.map((p) => ({ id: p.id, name: String(p.name || '') })), shared: c.shared.map((p) => p.id), others: Array.from(others), customers: c.customers };
  if (what === 'pause') rec.until = until; else rec.on = CAL.addDays(today, WAIT_DAYS);
  await refOf(db, email).set(rec);
  for (const p of list) if (p.was !== 'finished') await db.doc('players/' + p.id).set({ status: 'finished', closedByFamily: true, updatedAt: now }, { merge: true });   // finished: no lists, no notices, no texts
  for (const d of await rows(db.collection('pushSubs').where('email', '==', email))) await d.ref.delete();
  const kids = list.map((p) => first(p.name)).join(' and ');
  if (what === 'pause') await mail(deps, email, 'Your ProWorld account is paused', `Hello,\n\nYour ProWorld account is paused.${kids ? ` We keep ${kids}'s profile, history and reports` : ' We keep everything'} until ${nice(until)}. After that day it is deleted.\n\nTo come back, sign in and tap "Open my account again".`);
  else {
    await mail(deps, email, 'Your ProWorld account will be deleted', `Hello,\n\nYou asked us to delete your ProWorld account. It is closed now, and it is deleted for good on ${nice(rec.on)}. After that it cannot be brought back.\n\nWe keep only payment records and signed waivers.\n\nChanged your mind? Sign in before that day and tap "Keep my account".`);
    for (const o of others) await mail(deps, o, 'A ProWorld account you share will be deleted', `Hello,\n\nThe ProWorld account you share${kids ? ' for ' + kids : ''} will be deleted on ${nice(rec.on)}, as its account holder asked. If you think this is a mistake, call us before that day.`);
  }
  await desk(deps, `${what === 'pause' ? 'Account paused' : 'Account to be deleted on ' + nice(rec.on)} by the family: ${list.map((p) => p.name).join(', ') || who.name || 'a profile without a player'}.${what === 'delete' ? ' On that day also remove the family from Pipedrive and Play by Point.' : ''}`);
  return { ok: true, closed: shape(rec) };
}

async function reopen(db, who, deps) {
  deps = deps || {}; const ref0 = refOf(db, who.email);
  const r = await db.runTransaction(async (t) => { const x = await t.get(ref0); const cur = x.exists ? (x.data() || {}) : null; if (cur && cur.state === 'running') throw S.err(409, 'running', 'This account is being deleted. Call us at (561) 403-0008.'); if (cur) t.delete(ref0); return cur; });   // never while the night's deletion has begun
  if (!r) return { ok: true };
  for (const p of r.players || []) { if (p.was === 'finished') continue; const ref = db.doc('players/' + p.id); const s = await ref.get(); if (s.exists && (s.data() || {}).closedByFamily === true) await ref.set({ status: p.was, closedByFamily: false, updatedAt: deps.now ? deps.now() : Date.now() }, { merge: true }); }
  await mail(deps, low(who.email), 'Your ProWorld account is open again', 'Hello,\n\nYour ProWorld account is open again, as you left it.');
  await desk(deps, `Account opened again by the family: ${(r.players || []).map((p) => p.name).join(', ') || r.name || 'a profile without a player'}.`);
  return { ok: true };
}

/* ── the deletion ── */
const BY_PLAYER = [['familyDays', 'player'], ['familyCredits', 'player'], ['weekNotes', 'player'], ['followUps', 'player'], ['chatMood', 'player'], ['eventSignups', 'player'], ['coachChanges', 'player'], ['dayChanges', 'player'], ['familyRequests', 'player'], ['coachless', 'player'], ['leavingNotes', 'player'], ['smsLog', 'player'], ['contacts', 'playerId'], ['contactCheck', 'playerId'], ['videos', 'playerId'], ['journal', 'playerId'], ['assessments', 'playerId'], ['coachThreads', 'playerId'], ['outbox', 'pid']];
const BY_PLAYER_ID = ['goals', 'contactCheck', 'coachThreads', 'u10Checklist', 'coachless'];
const BY_EMAIL = [['familyRequests', 'email'], ['happiness', 'email'], ['eventSignups', 'email'], ['familyInvoiceLinks', 'email'], ['dayChanges', 'email'], ['pushSubs', 'email']];
const BY_EMAIL_ID = ['familyPrefs', 'familyLogins', 'pushState', 'clients'];
/* lists other people need (attendance, lessons, pay): the line stays, without the person */
const NAMELESS = ['sheets', 'courtSheets', 'coachMarks', 'coachWalkins', 'familyPrivates', 'backend', 'courtHolds', 'familyNotices', 'callLog', 'coachInbox', 'payPeriods', 'payExtras', 'rosterAlerts', 'rainCalls', 'smsBatches'];
const WIPE = /^(email|phone|phones|number|note|notes|text|body|parent|guardian|dob|photo|contact|address)$/i, NAMES = /^(name|playerName|kid|child|guest|title|label|shortName)$/i;
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* a copy of `v` without this family. gone = { ids: Map(id → tag), names: [full names], email } */
function nameless(v, gone) {
  let hit = false; const idRe = gone.ids.size ? new RegExp('(^|[^A-Za-z0-9-])(' + Array.from(gone.ids.keys()).map(esc).join('|') + ')(?=$|[^A-Za-z0-9-])', 'g') : null;
  const nameRe = gone.names.length ? new RegExp('(^|[^\\p{L}])(' + gone.names.map(esc).join('|') + ')(?=$|[^\\p{L}])', 'giu') : null; const mailRe = gone.email ? new RegExp(esc(gone.email), 'gi') : null;
  const str = (s) => { let o = s; if (idRe) o = o.replace(idRe, (m, a, id) => a + gone.ids.get(id)); if (nameRe) o = o.replace(nameRe, (m, a) => a + NOBODY); if (mailRe) o = o.replace(mailRe, ''); if (o !== s) hit = true; return o; };
  const isThem = (x) => typeof x === 'string' && (gone.ids.has(x) || (gone.email && low(x) === gone.email));
  const walk = (x) => {
    if (typeof x === 'string') return str(x);
    if (Array.isArray(x)) return x.filter((y) => { if (isThem(y)) { hit = true; return false; } return true; }).map(walk);
    if (!x || typeof x !== 'object' || Object.getPrototypeOf(x) !== Object.prototype) return x;
    const theirs = Object.values(x).some(isThem); const o = {};
    for (const k of Object.keys(x)) {
      if (gone.ids.has(k) || (gone.email && low(k) === gone.email) || (idRe && k.includes('|') && gone.ids.has(k.split('|')[0]))) { hit = true; continue; }        // a map kept per player
      if (theirs && typeof x[k] === 'string' && x[k]) { if (WIPE.test(k)) { o[k] = ''; hit = true; continue; } if (NAMES.test(k) && !isThem(x[k])) { o[k] = NOBODY; hit = true; continue; } }
      o[str(k)] = walk(x[k]);
    }
    return o;
  };
  const out = walk(v); return { hit, out };
}

async function erase(db, stripe, email, r, deps) {
  const now = deps.now ? deps.now() : Date.now(); const kids = r.players || []; const people = r.people || []; const done = { docs: 0, lines: 0, files: 0 };
  const del = async (ref) => { await ref.delete(); done.docs++; };
  const keepWaiver = async (w, name) => { const p = String((w && w.path) || ''); if (/^waivers\/[A-Za-z0-9._\/-]+$/.test(p) && !p.includes('..')) await db.doc('signedWaivers/' + sha(p)).set({ path: p, type: w.type || '', name: name || '', signedAt: w.at || 0, keptAt: now }); };
  const logins = Array.from(new Set([email].concat(r.others || [])));
  /* 1. the lists that stay, made nameless */
  const gone = { ids: new Map(kids.concat(people).filter((p) => ID.test(p.id)).map((p) => [p.id, r.tags[p.id]])), names: kids.concat(people).map((p) => String(p.name || '').trim()).filter((n) => /\S\s+\S/.test(n)), email };
  for (const col of NAMELESS) for (const d of await rows(db.collection(col))) {
    const x = d.data() || {}; if (!nameless(x, gone).hit && !nameless(d.id, gone).hit) continue;
    if (col === 'callLog' || (col === 'familyNotices' && x.personal === true)) { await del(d.ref); continue; }
    const id = nameless(d.id, gone); const to = id.hit ? db.doc(col + '/' + id.out) : d.ref;
    await db.runTransaction(async (t) => { const s = await t.get(d.ref); if (!s.exists) return; t.set(to, nameless(s.data() || {}, gone).out); if (id.hit) t.delete(d.ref); }); done.lines++;
  }
  /* 2. everything filed under a player */
  for (const p of kids) {
    if (!ID.test(p.id)) continue;
    const ob = await db.doc('onboarding/' + p.id).get(); if (ob.exists) { await keepWaiver((ob.data() || {}).waiver, p.name); await del(ob.ref); }
    for (const [col, f] of BY_PLAYER) for (const d of await rows(db.collection(col).where(f, '==', p.id))) {
      const x = d.data() || {};
      if (col === 'videos') { const path = String(x.path || ''); if (path.startsWith(`clips/${p.id}/`) && !path.includes('..') && deps.deleteFile) { await deps.deleteFile(path); done.files++; } }
      if (col === 'assessments') for (const b of await rows(d.ref.collection('body'))) await del(b.ref);
      await del(d.ref);
    }
    for (const col of BY_PLAYER_ID) { const s = await db.doc(col + '/' + p.id).get(); if (s.exists) await del(s.ref); }
    for (const e of logins) { const m = db.doc('assistantMemory/' + sha('pw:' + e + '|' + p.id)); if ((await m.get()).exists) await del(m); }
    for (const e of r.others || []) { const ref = db.doc('familyLogins/' + e); const s = await ref.get(); if (s.exists) await ref.set({ players: ((s.data() || {}).players || []).filter((x) => x !== p.id), updatedAt: now }, { merge: true }); }
    for (const d of await rows(db.collection('players/' + p.id + '/private'))) await del(d.ref);
    const ps = await db.doc('players/' + p.id).get(); if (ps.exists) await del(ps.ref);
  }
  /* 3. a child that is another parent's: this e-mail only leaves it */
  for (const id of r.shared || []) { const ref = db.doc(`players/${id}/private/contact`); const s = await ref.get(); if (s.exists) await ref.set({ logins: ((s.data() || {}).logins || []).filter((l) => low(l && l.email) !== email), updatedAt: now }, { merge: true }); const m = db.doc('assistantMemory/' + sha('pw:' + email + '|' + id)); if ((await m.get()).exists) await del(m); }
  /* 4. everything under the e-mail */
  for (const d of await rows(db.collection('tryouts').where('email', '==', email))) { const x = d.data() || {}; await keepWaiver(x.waiver, x.name); await del(d.ref); }
  for (const [col, f] of BY_EMAIL) for (const d of await rows(db.collection(col).where(f, '==', email))) await del(d.ref);
  for (const p of people) { const m = db.doc('assistantMemory/' + sha('pw:' + email + '|' + p.id)); if ((await m.get()).exists) await del(m); }
  { const s = await db.doc('signinCodes/' + sha('pw:' + email)).get(); if (s.exists) await del(s.ref); }
  for (const col of BY_EMAIL_ID) { const s = await db.doc(col + '/' + email).get(); if (s.exists) await del(s.ref); }
  /* 5. the payment account: cards and contact details off; Stripe keeps the invoices already made */
  const cus = new Set(r.customers || []); for await (const c of stripe.customers.list({ email, limit: 20 })) cus.add(c.id);
  for (const c of cus) {
    let k = null; try { k = await stripe.customers.retrieve(c); } catch (e) { if (!(e && (e.code === 'resource_missing' || e.statusCode === 404))) throw e; } if (!k || k.deleted) continue;
    const owner = low(k.email); if (owner && owner !== email && ((r.others || []).includes(owner) || (await db.doc('clients/' + owner).get()).exists || (await db.doc('familyLogins/' + owner).get()).exists)) continue;   // the other parent's own payment account
    const pms = []; for await (const m of stripe.paymentMethods.list({ customer: c, limit: 100 })) pms.push(m.id); for (const m of pms) await stripe.paymentMethods.detach(m); await stripe.customers.update(c, { name: 'Deleted account', email: '', phone: '', description: '', metadata: { account_deleted: new Date(now).toISOString().slice(0, 10) } });
  }
  /* 6. the sign-in */
  if (deps.removeLogin) await deps.removeLogin(email);
  return done;
}

/* every night: the deletions whose day has come, the pauses whose five years are over, and one that broke half way */
async function tick(db, stripe, today, deps) {
  deps = Object.assign({}, deps, { today }); const out = { looked: 0, deleted: 0, held: 0, errors: [] };
  for (const d of await rows(db.collection('accountClosings'))) {
    let r = d.data() || {}; const email = d.id; const due = r.state === 'running' || (r.state === 'deleting' && r.on && r.on <= today) || (r.state === 'paused' && r.until && r.until <= today); if (!due) continue; out.looked++;
    try {
      if (r.state !== 'running') {
        const players = []; for (const p of r.players || []) { const s = await db.doc('players/' + p.id).get(); if (s.exists) players.push(Object.assign({ id: p.id }, s.data())); }
        const c = await check(db, stripe, { email }, players, deps);
        if (c.blocks.length) { out.held++; if (!r.heldAt) { await d.ref.set({ heldAt: Date.now() }, { merge: true }); await desk(deps, `Account deletion waiting: ${(r.players || []).map((p) => p.name).join(', ') || r.name || 'a profile'}. ${c.blocks[0].words}`); } continue; }
        const tags = {}; (r.players || []).concat(r.people || []).forEach((p) => { tags[p.id] = 'removed-' + crypto.randomBytes(5).toString('hex'); });
        const go = await db.runTransaction(async (t) => { const s = await t.get(d.ref); const cur = s.exists ? (s.data() || {}) : null; if (!cur || cur.state !== r.state || cur.at !== r.at) return false; t.set(d.ref, { state: 'running', tags, customers: Array.from(new Set((cur.customers || []).concat(c.customers))) }, { merge: true }); return true; });   // reopened a moment ago: left alone
        if (go === false) continue; r = Object.assign({}, r, (await d.ref.get()).data());
      }
      const done = await erase(db, stripe, email, r, deps); await d.ref.delete(); out.deleted++; if (deps.log) deps.log('account deleted', done);
      await mail(deps, email, 'Your ProWorld account is deleted', 'Hello,\n\nYour ProWorld account and the personal information in it are deleted. We keep only payment records and signed waivers. Backup copies expire within 12 months.\n\nThank you for the time you spent with us.');
      await desk(deps, 'An account was deleted at the family\'s request. Remove it by hand where the app cannot reach: Pipedrive, Play by Point, and the child\'s folder under Videos in the backup Drive.');
    } catch (e) { out.errors.push(String((e && e.message) || e).slice(0, 200)); }
  }
  return out;
}

module.exports = { get, shape, check, close, reopen, tick, nameless, WAIT_DAYS, KEEP_YEARS };
