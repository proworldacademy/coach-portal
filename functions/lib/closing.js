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

/* what a lesson costs: the bill's own amount, the booking's, or the coach's price (a private the staff put in has no amount on it) */
const lessonCents = (x) => Number((x.bill || {}).cents) || Number(x.cents) || Number(require('./coachcal').centsOf(x.dur, x.coach)) || 0;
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
function shape(r) { return r ? { state: r.state, on: r.on || '', until: r.until || '', onWords: r.on ? nice(r.on) : '', untilWords: r.until ? nice(r.until) : '', held: r.held || '', kids: (r.players || []).map((p) => first(p.name)) } : null; }
async function contact(db, pid) { const x = await db.doc(`players/${pid}/private/contact`).get(); return x.exists ? (x.data() || {}) : {}; }
async function rows(q) { return (await q.get()).docs; }

/* Is anything running, owed or booked? Every read here is strict: one that fails stops the whole thing. */
async function check(db, stripe, who, players, deps) {
  const email = low(who.email); const today = (deps && deps.today) || CAL.todayET(); const own = [], shared = [], blocks = [];
  for (const p of players || []) { const m = low((await contact(db, p.id)).email); if (m === email) own.push(p); else if (m) shared.push(p); else blocks.push({ k: 'unclear', player: p.id, words: `${first(p.name)}'s profile has no main e-mail yet. Ask the front desk to add yours.` }); }   // whose child it is must be on file: never guessed
 const cl = await db.doc('clients/' + email).get(); const people = ((cl.exists && (cl.data() || {}).people) || []).filter((x) => x && ID.test(String(x.id)));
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
    for (const c of customers) for (const status of ['draft', 'open', 'uncollectible']) for await (const i of stripe.invoices.list({ customer: c, status, limit: 100 })) { const cents = i.amount_remaining != null ? i.amount_remaining : i.amount_due; if (cents > 0) blocks.push({ k: 'balance', cents, url: i.hosted_invoice_url || '', words: `${usd(cents)} is still to be paid${i.description ? ' (' + String(i.description).slice(0, 80) + ')' : ''}.` }); }
  } catch (e) { if (e && e.status) throw e; throw S.err(503, 'stripe', 'We could not check your payments just now. Please try again in a moment.'); }
  for (const p of own) { const en = p.enroll || {}; if (p.status !== 'finished' && !planned.has(p.id) && en.kind === 'semester' && en.endsOn && en.endsOn >= today) blocks.push({ k: 'training', player: p.id, words: `${first(p.name)}'s semester runs until ${nice(en.endsOn)}. Ask the front desk to end it first.` });
    else if (p.status !== 'finished' && !planned.has(p.id) && (en.pbp || /play ?by ?point/i.test(String(p.source || '')) || (p.pbp && p.pbp.in))) blocks.push({ k: 'training', player: p.id, words: `${first(p.name)} is still training with us. Ask the front desk to end the program first.` }); }
  const seen = new Map(); for (const id of ids) for (const d of await rows(db.collection('familyPrivates').where('player', '==', id))) seen.set(d.id, d.data() || {});
  for (const d of await rows(db.collection('familyPrivates').where('email', '==', email))) seen.set(d.id, d.data() || {});       // also one this parent booked for a child of the other parent
  for (const [id, x] of seen) { const st = (x.bill || {}).state; if (st === 'paid') continue;
    if (st === 'owed') blocks.push({ k: 'balance', private: id, cents: lessonCents(x), words: `${usd(lessonCents(x))} for the private lesson of ${nice(x.date)} is still to be paid.` });      // owed first: a late cancel is canceled and owed
    else if (x.status === 'canceled') continue;
    else if (x.date >= today) blocks.push({ k: 'booked', words: `A private lesson is booked for ${nice(x.date)}. Cancel it first.` });
    else if (x.date >= CAL.addDays(today, -60)) blocks.push({ k: 'balance', private: id, cents: lessonCents(x), words: `The private lesson of ${nice(x.date)}${lessonCents(x) ? ' (' + usd(lessonCents(x)) + ')' : ''} is not billed yet.` }); }
  for (const id of ids) {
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
  let payer = false; for (const p of c.own) for (const d of await rows(db.collection('enrollments').where('player', '==', p.id))) { const k = (d.data() || {}).customer; if (/^cus_/.test(String(k || ''))) { let o = null; try { o = await stripe.customers.retrieve(k); } catch (e) { o = null; } if (o && low(o.email) && low(o.email) !== email) payer = true; } }
  const y = Number(today.slice(0, 4)) + KEEP_YEARS; const until = y + (today.slice(5) === '02-29' ? '-02-28' : today.slice(4));
  const rec = { state: what === 'pause' ? 'paused' : 'deleting', at: now, name: String(who.name || ''), players: list, people: c.people.map((p) => ({ id: p.id, name: String(p.name || '') })), shared: c.shared.map((p) => p.id), others: Array.from(others), customers: c.customers };
  if (what === 'pause') rec.until = until; else rec.on = CAL.addDays(today, WAIT_DAYS);
  await db.runTransaction(async (t) => { const x = await t.get(refOf(db, email)); if (x.exists && (x.data() || {}).state === 'running') throw S.err(409, 'running', 'This account is being deleted.'); t.set(refOf(db, email), rec); });
  for (const p of list) if (p.was !== 'finished') await db.doc('players/' + p.id).set({ status: 'finished', closedByFamily: true, updatedAt: now }, { merge: true });   // finished: no lists, no notices, no texts
  for (const d of await rows(db.collection('pushSubs').where('email', '==', email))) await d.ref.delete();
  const kids = list.map((p) => first(p.name)).join(' and ');
  if (what === 'pause') await mail(deps, email, 'Your ProWorld account is paused', `Hello,\n\nYour ProWorld account is paused.${kids ? ` We keep ${kids}'s profile, history and reports` : ' We keep everything'} until ${nice(until)}. After that day it is deleted.\n\nTo come back, sign in and tap "Open my account again".`);
  else {
    await mail(deps, email, 'Your ProWorld account will be deleted', `Hello,\n\nYou asked us to delete your ProWorld account. It is closed now, and it is deleted for good on ${nice(rec.on)}. After that it cannot be brought back.\n\nWe keep only payment records and signed waivers.\n\nChanged your mind? Sign in before that day and tap "Keep my account".`);
    for (const o of others) await mail(deps, o, 'A ProWorld account you share will be deleted', `Hello,\n\nThe ProWorld account you share${kids ? ' for ' + kids : ''} will be deleted on ${nice(rec.on)}, as its account holder asked. If you think this is a mistake, call us before that day.`);
  }
  await desk(deps, `${what === 'pause' ? 'Account paused' : 'Account to be deleted on ' + nice(rec.on)} by the family: ${list.map((p) => p.name).join(', ') || who.name || 'a profile without a player'}.${what === 'delete' ? `${payer ? ' Someone else has also paid for this child: check with them before that day.' : ''} To stop it, an owner opens the family\'s page from the app and taps Keep my account.` : ''}`);
  return { ok: true, closed: shape(rec) };
}

/* the family itself, or an owner for it (by): the children and the record change together, or not at all */
async function reopen(db, who, deps, by) {
  deps = deps || {}; const ref0 = refOf(db, who.email); const now = deps.now ? deps.now() : Date.now();
  const r = await db.runTransaction(async (t) => {
    const x = await t.get(ref0); const cur = x.exists ? (x.data() || {}) : null; if (!cur) return null;
    if (cur.state === 'running') throw S.err(409, 'running', 'This account is being deleted. Call us at (561) 403-0008.');
    const back = []; for (const p of cur.players || []) { const s = await t.get(db.doc('players/' + p.id)); const d = s.exists ? (s.data() || {}) : null; if (d && d.closedByFamily === true) back.push([s.ref, d.status === 'finished' ? p.was : d.status]); }
    back.forEach(([ref, status]) => t.set(ref, { status, closedByFamily: false, updatedAt: now }, { merge: true })); t.delete(ref0); return cur;
  });
  if (!r) return { ok: true };
  await mail(deps, low(who.email), 'Your ProWorld account is open again', 'Hello,\n\nYour ProWorld account is open again, as you left it.');
  await desk(deps, `Account opened again by ${by ? 'an owner' : 'the family'}: ${(r.players || []).map((p) => p.name).join(', ') || r.name || 'a profile without a player'}.`);
  return { ok: true };
}

/* an owner says a private was paid outside the app (at the desk, in Play by Point): the only way an owed lesson leaves the list */
async function settlePrivate(db, id, by, deps) {
  id = String(id || ''); if (!/^[A-Za-z0-9_.-]{1,120}$/.test(id)) throw S.err(400, 'private', 'Which lesson?'); const ref = db.doc('familyPrivates/' + id); const now = deps && deps.now ? deps.now() : Date.now();
  return db.runTransaction(async (t) => { const s = await t.get(ref); if (!s.exists) throw S.err(404, 'private', 'That lesson is not on file.'); const x = s.data() || {}; if ((x.bill || {}).state === 'paid') return { ok: true };
    t.set(ref, { bill: { state: 'paid', cents: lessonCents(x), by, hand: true, paidAt: now } }, { merge: true }); return { ok: true }; });
}

/* ── the deletion ── */
const BY_PLAYER = [['familyDays', 'player'], ['familyCredits', 'player'], ['weekNotes', 'player'], ['followUps', 'player'], ['chatMood', 'player'], ['eventSignups', 'player'], ['coachChanges', 'player'], ['dayChanges', 'player'], ['familyRequests', 'player'], ['coachless', 'player'], ['leavingNotes', 'player'], ['smsLog', 'player'], ['contacts', 'playerId'], ['contactCheck', 'playerId'], ['videos', 'playerId'], ['journal', 'playerId'], ['assessments', 'playerId'], ['coachThreads', 'playerId'], ['outbox', 'pid']];
const BY_PLAYER_ID = ['goals', 'contactCheck', 'coachThreads', 'u10Checklist', 'coachless'];
const BY_EMAIL = [['enrollMedia', 'email'], ['switchRoster', 'email'], ['customPlans', 'email'], ['familyRequests', 'email'], ['happiness', 'email'], ['eventSignups', 'email'], ['familyInvoiceLinks', 'email'], ['dayChanges', 'email'], ['pushSubs', 'email']];
const BY_EMAIL_ID = ['familyPrefs', 'familyLogins', 'pushState', 'clients'];
/* lists other people need (attendance, lessons, pay): the line stays, without the person */
const NAMELESS = ['sheets', 'courtSheets', 'weekBoards', 'coachMarks', 'coachWalkins', 'familyPrivates', 'courtHolds', 'backend', 'familyNotices', 'callLog', 'coachInbox', 'payPeriods', 'payExtras', 'rosterAlerts', 'rainCalls', 'smsBatches', 'discounts'];
const WIPE = /^(email|phone|phone2|phones|number|note|notes|text|body|parent|guardian|dob|photo|contact|address)$/i, NAMES = /^(name|playerName|kid|child|guest|shortName)$/i, COACH = /^(coach|coach2|coach3|key|coachName|coaches|staff)$/i;
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ten = (v) => { const d = String(v || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? d : ''; };
const mailRe = (e) => new RegExp('(^|[^A-Za-z0-9._%+\'-])' + esc(e) + '(?![A-Za-z0-9_%+-]|[.@][A-Za-z0-9])', 'gi');                      // the whole address: ann@x.com is not joann@x.com
const nameRe = (names) => (names.length ? new RegExp('(^|[^\\p{L}])(' + names.map(esc).join('|') + ')(?=$|[^\\p{L}])', 'giu') : null);

/* a copy of `v` without this family. gone = { ids: Map(id → tag), names: [full names], email, refs: Set(their lessons) }.
   A name is taken out only inside an object that carries the player's id or the exact e-mail: another child, or a coach, may have the same name. */
function nameless(v, gone) {
  let hit = false; const idRe = gone.ids.size ? new RegExp('(^|[^A-Za-z0-9-])(' + Array.from(gone.ids.keys()).map(esc).join('|') + ')(?=$|[^A-Za-z0-9-])', 'g') : null;
  const nRe = nameRe(gone.names); const mRe = gone.email ? mailRe(gone.email) : null; const refs = gone.refs || new Set();
  const str = (s, theirs) => { let o = s; if (idRe && !/\s/.test(o)) o = o.replace(idRe, (m, a, id) => a + gone.ids.get(id)); if (mRe) o = o.replace(mRe, '$1'); if (theirs && nRe) o = o.replace(nRe, (m, a) => a + NOBODY); if (o !== s) hit = true; return o; };
  const isMail = (x) => typeof x === 'string' && !!gone.email && low(x) === gone.email; const isThem = (x) => typeof x === 'string' && (gone.ids.has(x) || refs.has(x) || isMail(x));
  const walk = (x, theirs) => {
    if (typeof x === 'string') return str(x, theirs);
    if (Array.isArray(x)) return x.filter((y) => { if (isMail(y)) { hit = true; return false; } return true; }).map((y) => walk(y, false));       // an id in a list becomes the tag, so a count stays right
    if (!x || typeof x !== 'object' || Object.getPrototypeOf(x) !== Object.prototype) return x;
    const mine = Object.values(x).some(isThem); const o = {};
    for (const k of Object.keys(x)) {
      if (gone.ids.has(k) || (gone.email && low(k) === gone.email) || (k.includes('|') && gone.ids.has(k.split('|')[0]))) { hit = true; continue; }        // a map kept per player
      if (mine && typeof x[k] === 'string' && x[k] && !isThem(x[k])) { if (WIPE.test(k)) { o[k] = ''; hit = true; continue; } if (NAMES.test(k)) { o[k] = NOBODY; hit = true; continue; } }
      o[idRe && !/\s/.test(k) ? k.replace(idRe, (m, a, id) => { hit = true; return a + gone.ids.get(id); }) : k] = walk(x[k], mine && !COACH.test(k));
    }
    return o;
  };
  const out = walk(v, false); return { hit, out };
}
/* the team's own words (Locker Room, the Admin log): the address, the number, and a name nobody else has */
function scrubText(v, gone) {
  let hit = false; const res = [[gone.email ? mailRe(gone.email) : null, '$1'], [nameRe(gone.sole || []), '$1' + NOBODY]].filter((r) => r[0]).concat((gone.phones || []).map((d) => [new RegExp('(^|[^0-9])(\\+?1[ .-]?)?\\(?' + d.slice(0, 3) + '\\)?[ .-]{0,2}' + d.slice(3, 6) + '[ .-]?' + d.slice(6) + '(?![0-9])', 'g'), '$1']));
  const walk = (x) => { if (typeof x === 'string') { let o = x; res.forEach(([re, to]) => { o = o.replace(re, to); }); if (o !== x) hit = true; return o; } if (Array.isArray(x)) return x.map(walk); if (!x || typeof x !== 'object' || Object.getPrototypeOf(x) !== Object.prototype) return x; const o = {}; for (const k of Object.keys(x)) o[k] = walk(x[k]); return o; };
  const out = walk(v); return { hit, out };
}

/* read once, before anything is removed, and kept on the record: a run that broke half way finishes with the same facts */
async function factsOf(db, email, r, own, people) {
  const phones = new Set(); const add = (v) => { const t = ten(v); if (t) phones.add(t); }; const names = new Set(); const full = (n) => { n = String(n || '').trim(); if (/\S\s+\S/.test(n)) names.add(n); };
  own.concat(people).forEach((p) => full(p.name)); full(r.name); const refs = new Set(); const tags = {};
  for (const p of own) { const c = await contact(db, p.id); [c.phone, c.phone2].concat((Array.isArray(c.extra) ? c.extra : []).map((x) => x && x.phone)).forEach(add); full(c.guardian); }
  { const c = await db.doc('clients/' + email).get(); if (c.exists) { add((c.data() || {}).phone); full((c.data() || {}).name); } }
  for (const p of own.concat(people)) for (const d of await rows(db.collection('familyPrivates').where('player', '==', p.id))) refs.add(d.id);
  const mine = new Set(own.map((p) => p.id)); const others = new Set(); for (const d of await rows(db.collection('players'))) if (!mine.has(d.id)) others.add(low((d.data() || {}).name)); for (const d of await rows(db.collection('staff'))) others.add(low((d.data() || {}).name));
  own.concat(people).forEach((p) => { tags[p.id] = (p.legacyRate === true ? 'removed-l-' : 'removed-') + crypto.randomBytes(5).toString('hex'); });      // "l": the coach keeps the old price for the lessons already given (lib/payroll2.js)
  return { tags, phones: Array.from(phones), names: Array.from(names), sole: Array.from(names).filter((n) => !others.has(low(n))), refs: Array.from(refs) };
}

async function erase(db, stripe, email, r, deps) {
  const now = deps.now ? deps.now() : Date.now(); const kids = r.players || []; const people = r.people || []; const done = { docs: 0, lines: 0, files: 0 };
  const del = async (ref) => { await ref.delete(); done.docs++; };
  const keepWaiver = async (w, name) => { const p = String((w && w.path) || ''); if (/^waivers\/[A-Za-z0-9._\/-]+$/.test(p) && !p.includes('..')) await db.doc('signedWaivers/' + sha(p)).set({ path: p, type: w.type || '', name: name || '', signedAt: w.at || 0, keptAt: now }); };
  const logins = Array.from(new Set([email].concat(r.others || [])));
  /* 1. the lists that stay, made nameless */
  const gone = { ids: new Map(kids.concat(people).filter((p) => ID.test(p.id)).map((p) => [p.id, r.tags[p.id]])), names: r.names || [], sole: r.sole || [], phones: r.phones || [], refs: new Set(r.refs || []), email };
  const idRe = gone.ids.size ? new RegExp('(^|[^A-Za-z0-9-])(' + Array.from(gone.ids.keys()).map(esc).join('|') + ')(?=$|[^A-Za-z0-9-])', 'g') : /$^/g;
  for (const col of NAMELESS) for (const d of await rows(db.collection(col))) {
    const x = d.data() || {}; const idTo = d.id.replace(idRe, (m, a, id) => a + gone.ids.get(id)); const moved = idTo !== d.id; if (!moved && !nameless(x, gone).hit) continue;       // a document's name changes for the player's id only
    if (col === 'callLog' && !(x.players || []).some((p) => p && !gone.ids.has(typeof p === 'string' ? p : p.id))) { await del(d.ref); continue; }
    if (col === 'familyNotices' && x.personal === true && (x.to || []).every((e) => low(e) === email)) { await del(d.ref); continue; }
    const to = moved ? db.doc(col + '/' + idTo) : d.ref;
    await db.runTransaction(async (t) => { const s = await t.get(d.ref); if (!s.exists) return; t.set(to, nameless(s.data() || {}, gone).out); if (moved) t.delete(d.ref); }); done.lines++;
  }
  const words = async (ref, x) => { if (!scrubText(x, gone).hit) return; await db.runTransaction(async (t) => { const s = await t.get(ref); if (s.exists) t.set(ref, scrubText(s.data() || {}, gone).out); }); done.lines++; };
  for (const col of ['adminLog', 'backend', 'smsBatches', 'payPeriods']) for (const d of await rows(db.collection(col))) await words(d.ref, d.data() || {});
  for (const c of await rows(db.collection('teamChats'))) { const x = c.data() || {}; if (x.last && scrubText(x.last, gone).hit) await c.ref.set({ last: scrubText(x.last, gone).out }, { merge: true }); for (const m of await rows(c.ref.collection('messages'))) await words(m.ref, m.data() || {}); }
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
    for (const d of await rows(db.collection('smsLog').where('players', 'array-contains', p.id))) { const left = ((d.data() || {}).players || []).filter((x) => !gone.ids.has(x)); if (left.length) await d.ref.set({ players: left }, { merge: true }); else await del(d.ref); }      // a family's own replies
    for (const d of await rows(db.collection('enrollments').where('player', '==', p.id))) await d.ref.set({ player: r.tags[p.id], done: true }, { merge: true });      // the payment record stays; its id may be given to a new child one day
    for (const col of BY_PLAYER_ID) { const s = await db.doc(col + '/' + p.id).get(); if (s.exists) await del(s.ref); }
    for (const e of logins) { const m = db.doc('assistantMemory/' + sha('pw:' + e + '|' + p.id)); if ((await m.get()).exists) await del(m); }
    for (const e of r.others || []) { const ref = db.doc('familyLogins/' + e); const s = await ref.get(); if (s.exists) await ref.set({ players: ((s.data() || {}).players || []).filter((x) => x !== p.id), updatedAt: now }, { merge: true }); }
    for (const e of r.others || []) { const ref = db.doc('agreements/' + e); const s = await ref.get(); if (s.exists) { const x = s.data() || {}; const off = (l) => (l || []).filter((id) => id !== p.id); await ref.set({ players: off(x.players), history: (x.history || []).map((h) => Object.assign({}, h, { players: off(h.players) })) }, { merge: true }); } }
    for (const d of await rows(db.collection('players/' + p.id + '/private'))) await del(d.ref);
    const ps = await db.doc('players/' + p.id).get(); if (ps.exists) await del(ps.ref);
  }
  /* 3. a child that is another parent's: this e-mail only leaves it */
  for (const id of r.shared || []) { const pr = db.doc('players/' + id); const ps = await pr.get(); if (ps.exists && (ps.data() || {}).closedByFamily === true) await pr.set({ status: ps.data().status === 'finished' ? ((r.was || {})[id] || 'finished') : ps.data().status, closedByFamily: false, updatedAt: now }, { merge: true });      // closed with this account, the other parent's now: as it was before
    { const mr = db.doc(`players/${id}/private/media`); const ms = await mr.get(); if (ms.exists) { const off = (x) => (low(x && x.email) === email ? Object.assign({}, x, { by: '', email: '' }) : x); const x = ms.data() || {}; await mr.set(Object.assign(off(x), { history: (x.history || []).map(off) })); } }      // the answer stays, without who gave it
    const ref = db.doc(`players/${id}/private/contact`); const s = await ref.get(); if (s.exists) await ref.set({ logins: ((s.data() || {}).logins || []).filter((l) => low(l && l.email) !== email), updatedAt: now }, { merge: true }); const m = db.doc('assistantMemory/' + sha('pw:' + email + '|' + id)); if ((await m.get()).exists) await del(m); }
  /* 4. everything under the e-mail */
  const kidNames = new Set(kids.map((p) => low(p.name))); const adult = new Set((r.names || []).map(low));
  for (const d of (await rows(db.collection('tryouts'))).filter((d) => { const x = d.data() || {}; return low(x.email) === email || (!x.email && ((r.phones || []).includes(ten(x.phone)) || (kidNames.has(low(x.name)) && adult.has(low(x.parent))))); })) { const x = d.data() || {}; await keepWaiver(x.waiver, x.name); await del(d.ref); }
  for (const [col, f] of BY_EMAIL) for (const d of await rows(db.collection(col).where(f, '==', email))) await del(d.ref);
  for (const p of people) { const m = db.doc('assistantMemory/' + sha('pw:' + email + '|' + p.id)); if ((await m.get()).exists) await del(m); }
  { const s = await db.doc('agreements/' + email).get(); if (s.exists) { const x = s.data() || {}; await db.doc('signedWaivers/' + sha('agreement:' + email)).set({ type: 'enrollment agreement', version: x.version || '', name: x.name || '', signedAt: x.at || 0, history: (x.history || []).map((h) => ({ version: h.version || '', at: h.at || 0, name: h.name || '' })), keptAt: now }); await del(s.ref); } }      // the accepted agreement is kept like a signed waiver, without the e-mail
  { const s = await db.doc('signinCodes/' + sha('pw:' + email)).get(); if (s.exists) await del(s.ref); }
  for (const col of BY_EMAIL_ID) { const s = await db.doc(col + '/' + email).get(); if (s.exists) await del(s.ref); }
  /* 5. the payment account: cards and contact details off; Stripe keeps the invoices already made */
  const cus = new Set(r.customers || []); for await (const c of stripe.customers.list({ email, limit: 20 })) cus.add(c.id);
  for (const c of cus) {
    let k = null; try { k = await stripe.customers.retrieve(c); } catch (e) { if (!(e && (e.code === 'resource_missing' || e.statusCode === 404))) throw e; } if (!k || k.deleted) continue;
    if (low(k.email) && low(k.email) !== email) continue;   // somebody else's payment account (the other parent, a grandparent)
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
    let r = d.data() || {}; const email = d.id; const due = r.state === 'running' || (r.state === 'deleting' && r.on && r.on <= today) || (r.state === 'paused' && r.until && r.until <= today); if (!due) continue;
    if (out.deleted >= 5) break;   // the rest tomorrow: each one reads many lists
    out.looked++; const whoWords = (r.players || []).map((p) => p.name).join(', ') || r.name || 'a profile';
    try {
      if (r.state !== 'running') {
        const hold = async (words) => { out.held++; if (r.held === words) return; await d.ref.set({ held: words, heldAt: Date.now() }, { merge: true }); await desk(deps, `Account deletion waiting: ${whoWords}. ${words}`); if (!r.held) await mail(deps, email, 'Your account deletion is waiting', `Hello,\n\nWe could not delete your ProWorld account yet: ${words}\n\nWe delete it as soon as this is settled.`); };
        if (deps.isTeam && await deps.isTeam(email)) { await hold('This e-mail is now a team login. Ask an owner.'); continue; }
        /* who is on the account today, not on the day it was closed: a child may be the other parent's by now, or be training again */
        const ids = new Set((r.players || []).map((p) => p.id).concat(r.shared || [])); if (deps.idsOf) for (const id of await deps.idsOf(email)) ids.add(id);
        const players = []; for (const id of ids) { const s = await db.doc('players/' + id).get(); if (s.exists) players.push(Object.assign({}, s.data(), { id })); }
        const c = await check(db, stripe, { email }, players, deps); if (c.blocks.length) { await hold(c.blocks[0].words); continue; }
        const back = c.own.find((p) => p.status !== 'finished'); if (back) { await hold(`${first(back.name)} is on the roster again. Ask the front desk.`); continue; }
        const facts = await factsOf(db, email, r, c.own, c.people);
        const next = Object.assign({ state: 'running', was: Object.fromEntries((r.players || []).map((p) => [p.id, p.was])), players: c.own.map((p) => ({ id: p.id, name: String(p.name || ''), was: p.status || '' })), people: c.people.map((p) => ({ id: p.id, name: String(p.name || '') })), shared: c.shared.map((p) => p.id), customers: Array.from(new Set((r.customers || []).concat(c.customers))) }, facts);
        const go = await db.runTransaction(async (t) => { const s = await t.get(d.ref); const cur = s.exists ? (s.data() || {}) : null; if (!cur || cur.state !== r.state || cur.at !== r.at) return false; t.set(d.ref, Object.assign({}, cur, next)); return true; });   // reopened a moment ago: left alone
        if (go === false) continue; r = Object.assign({}, r, next);
      }
      const done = await erase(db, stripe, email, r, deps); await d.ref.delete(); out.deleted++; if (deps.log) deps.log('account deleted', done);
      await mail(deps, email, 'Your ProWorld account is deleted', 'Hello,\n\nYour ProWorld account and the personal information in it are deleted. We keep only payment records and signed waivers. Older safety copies are kept apart, only to recover from a system failure.\n\nThank you for the time you spent with us.');
      await desk(deps, 'An account was deleted at the family\'s request. Remove it by hand where the app cannot reach: Pipedrive, Play by Point, Monday, Slack, and the child\'s folder under Videos in the backup Drive.');
    } catch (e) { out.errors.push(String((e && e.message) || e).slice(0, 200)); try { if (!r.failedAt) { await d.ref.set({ failedAt: Date.now() }, { merge: true }); await desk(deps, `Account deletion did not finish: ${whoWords}. It is tried again tomorrow night. If this line is the last one about it in two days, tell the developer.`); } } catch (x) { /* logged above */ } }
  }
  return out;
}

module.exports = { get, shape, check, close, reopen, settlePrivate, tick, nameless, scrubText, WAIT_DAYS, KEEP_YEARS };
