/* ProWorld Academy — the billing engine behind /backend and /enroll (Cloud Functions for Firebase, 2nd gen).
   One HTTPS function, `api`, answers /api/* through the Hosting rewrite in firebase.json; one scheduled function, `dailyBilling`,
   runs every morning at 05:05 Delray Beach time: paid checkouts without their follow-through, break-month credits, the late-fee
   timeline, holds that were paid, and the roster against Stripe.
   The Stripe key is a Secret Manager secret named STRIPE_SECRET_KEY (a sandbox key = test mode, a live restricted key = live).
   Everything a payment changes on the roster — the player record, the parent details, the note for Monday, the Slack messages
   and the family's text — lives in lib/roster.js and lib/notify.js (settings/notify in the database, written by an owner). */
'use strict';
const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const BACKUP = require('./lib/backup');
const DRIVECOPY = require('./lib/drivecopy');
const LESSONS = require('./lib/lessons');
const LEDGER = require('./lib/ledger');
/* the sibling discount an owner set in Admin (settings/billing.siblingPercent); nothing set → the rules file decides */
/* Billing a private (brief c-5, Dec 17, 2026): the family's card on file is charged only when that family is billed in the app
   (the Admin switch for the family, or for a program one of its players is in; both off by default). Otherwise nothing is charged
   and Admin bills it by hand, as today. */
function privateDeps(db, stripe) {
  return { tellCoach: (name, text) => LESSONS.tellCoach(db, name, text), tellDesk: (text) => NOTIFY.slack(db, 'desk', '*Private*', [text]),
    tellFamily: async (email, m) => { try { await PUSH.send(db, [email], m.push); } catch (e) { /* no phone on */ } try { await NOTICES.personal(db, email, m.push); } catch (e) { /* the bell misses one line */ } await MAIL.send(db, { to: email, subject: m.subject, text: await helloName(db, email, m.text) }); },
    charge: async (email, cents, label, id, qb) => {
      const set = await FAMILY.inAppSettings(db); let on = set.inApp.families[String(email || '').toLowerCase()] === true;
      if (!on) { try { const found = await FAMILY.findPlayers(db, stripe, email); on = (found.players || []).some((p) => FAMILY.billedInApp(set, p, email)); } catch (e) { on = false; } }
      if (!on) return { skip: true };
      const card = await S.cardOnFile(stripe, email); if (!card) return { ok: false };
      let pi = null;
      try { pi = await stripe.paymentIntents.create({ amount: cents, currency: 'usd', customer: card.customer, payment_method: card.pm, payment_method_types: ['card'], confirm: true, description: String(label).slice(0, 900), metadata: Object.assign({ kind: 'lesson', private: id, source: 'proworld-backend', paid_with: 'card-on-file' }, qb || {}), receipt_email: email }, { idempotencyKey: 'private_' + id }); }
      catch (e) { logger.warn('private not charged', { id, code: (e && e.code) || '', type: (e && e.type) || '' }); return { ok: false }; }
      if (pi.status === 'succeeded') return { ok: true, intent: pi.id, card: card.brand + ' ' + card.last4 };
      try { await stripe.paymentIntents.cancel(pi.id); } catch (e) { /* it expires on its own */ } return { ok: false }; } };
}
/* The adults of a family (F-40, Dec 17, 2026): an adult player added by one parent shows for every sign-in of the same family.
   The family is the e-mails on its players' own contact records (the main one and the sign-ins the family added), nothing wider. */
/* F-37 (App Testing): academy e-mails opened with a bare "Hello,". With a name on the client profile it greets by first name. */
async function helloName(db, email, text) {
  const t = String(text || ''); if (!/^Hello,\n/.test(t)) return t;
  try { const c = await CLIENT.get(db, email); const first = S.clean(String((c && c.name) || '').trim().split(/\s+/)[0], 30); return first && /^[\p{L}'-]+$/u.test(first) ? t.replace(/^Hello,/, `Hello ${first},`) : t; } catch (e) { return t; }
}
async function familyPeople(db, email, players) {
  const low = (v) => String(v || '').trim().toLowerCase(); const ems = new Set([low(email)]);
  for (const p of players || []) { try { const c = await db.doc(`players/${p.id}/private/contact`).get(); const d = c.exists ? (c.data() || {}) : {}; if (d.email) ems.add(low(d.email)); for (const l of (Array.isArray(d.logins) ? d.logins : [])) if (l && l.email) ems.add(low(l.email)); } catch (e) { /* this player adds nobody */ } }
  const out = [];
  for (const e of ems) { try { for (const x of CLIENT.people(await CLIENT.get(db, e))) if (!out.some((y) => y.id === x.id)) out.push(x); } catch (e2) { /* next */ } }
  return out;
}
async function siblingOpts(db) { try { const d = await db.doc('settings/billing').get(); const v = d.exists ? (d.data() || {}).siblingPercent : undefined; return v === undefined ? {} : { siblingPercent: v }; } catch (e) { return {}; } }
const IDEAS = require('./lib/ideas');
const PLAN = require('./lib/plan');
const CAL = require('./lib/calendar');
const CAT = require('./lib/catalog');
const S = require('./lib/stripe');
const CHECKOUT = require('./lib/checkout');
const JOBS = require('./lib/jobs');
const ADMIN = require('./lib/admin');
const ROSTER = require('./lib/roster');
const NOTIFY = require('./lib/notify');
const DB = require('./lib/db');
const SYNC = require('./lib/catalog-sync');
const PRICEEDIT = require('./lib/priceedit');
const SWITCH = require('./lib/switch');
const REMOVE = require('./lib/remove');
const FEED = require('./lib/feed');
const FAMILY = require('./lib/family');
const VOICE = require('./lib/voice');
const SMS = require('./lib/sms');
const MONDAY = require('./lib/mondayimport');
const CONTACTS = require('./lib/contacts');
const COACHTEXT = require('./lib/coachtext');
const PUSH = require('./lib/push');
const SIGNIN = require('./lib/signin');
const MAIL = require('./lib/mail');
const USERS = require('./lib/users');
const TEAM = require('./lib/team');
const COACHCAL = require('./lib/coachcal');
const COURTS = require('./lib/courts');
const SCHED = require('./lib/schedule');
const CARE = require('./lib/care');
const ATTEND = require('./lib/attend');
const PAYROLL = require('./lib/payroll');
const PAYPROFILE = require('./lib/payprofile');
const PAYROLL2 = require('./lib/payroll2');
const TIMESHEET = require('./lib/timesheet');
const COURTSHEET = require('./lib/courtsheet');
const WEEKBOARD = require('./lib/weekboard');
const WEEKOLIVIA = require('./lib/weekolivia');
const CLIENT = require('./lib/client');
const ASSISTANT = require('./lib/assistant');
const BRAIN = require('./lib/brain');
const DICTATE = require('./lib/dictate');
const CLOSING = require('./lib/closing');
const MEDIA = require('./lib/media');
const TERMS = require('./lib/terms');
/* Who is told what, for the schedule (Nov 20, 2026). Owners: the staff records marked owner and the owner sign-ins. */
async function ownerEmails(db) { const out = new Set(); try { (await db.collection('staff').where('owner', '==', true).get()).docs.forEach((d) => out.add(String(d.id).toLowerCase())); } catch (e) { /* the sign-ins below */ }
  try { const auth = require('firebase-admin/auth').getAuth(); for (const uid of ADMIN.OWNERS || []) { try { const u = await auth.getUser(uid); if (u.email) out.add(u.email.toLowerCase()); } catch (e) { /* next */ } } } catch (e) { /* none */ } return Array.from(out); }
async function directorEmails(db) { const out = new Set(); try { (await db.collection('groups').get()).docs.forEach((d) => ((d.data() || {}).directors || []).forEach((e) => out.add(String(e).toLowerCase()))); } catch (e) { /* none */ } return Array.from(out); }
/* Pause and Delete my account (lib/closing.js, Dec 30, 2026) */
function closeDeps(db) { return {
  isTeam: async (e) => (await db.collection('staff').doc(e).get()).exists || (await ownerEmails(db)).includes(e),
  mail: (m) => MAIL.send(db, m), tellDesk: (text) => NOTIFY.slack(db, 'desk', '*Account*', [text]),
  deleteFile: (path) => new (require('@google-cloud/storage').Storage)().bucket(require('./lib/clips').BUCKET).file(path).delete({ ignoreNotFound: true }),
  removeLogin: async (email) => { const auth = require('firebase-admin/auth').getAuth(); let u = null; try { u = await auth.getUserByEmail(email); } catch (e) { if (!e || e.code !== 'auth/user-not-found') throw e; } if (u) await auth.deleteUser(u.uid); },
  idsOf: (email) => { FAMILY.forgetParents(); return FAMILY.idsByParent(db, email); }, log: (t, n) => logger.info(t, n) }; }
function schedDeps(db) { const many = async (emails, title, text, url) => { for (const e of emails) { try { await TEAM.direct(db, e, text); } catch (err) { /* next */ } } try { if (emails.length) await PUSH.send(db, emails, { title, body: text.slice(0, 180), url, tag: 'schedule' }); } catch (err) { /* no phone on */ } };
  return { tellCoach: (name, text) => LESSONS.tellCoach(db, name, text), tellDesk: (text) => NOTIFY.slack(db, 'desk', '*Schedule*', [text]),
    tellFamily: async (email, m) => { try { await PUSH.send(db, [email], m.push); } catch (e) { /* no phone on */ } try { await NOTICES.personal(db, email, m.push); } catch (e) { /* the bell misses one line */ } await MAIL.send(db, { to: email, subject: m.subject, text: await helloName(db, email, m.text) }); },
    tellOwners: async (text) => many(await ownerEmails(db), 'Time off request', text, '/portal#/calendar'),
    tellStaff: async (text) => { try { await NOTIFY.slack(db, 'desk', '*Rain*', [text]); } catch (e) { /* next */ } await many(Array.from(new Set((await ownerEmails(db)).concat(await directorEmails(db)))), 'Rain', text, '/backend'); } }; }
const NEWS = require('./lib/news');
const NOTICES = require('./lib/notices');
const AUDIT = require('./lib/audit');
const BILLING = require('./lib/billing');
const REFUNDS = require('./lib/refunds');
const HAPPY = require('./lib/happy');
const WALKPAY = require('./lib/walkpay');
/* promo codes at checkout (row 332): the owners' codes are checked and counted by lib/promo.js */
const promoOpts = (db) => ({ check: (code, cents) => require('./lib/promo').check(db, code, CAL.todayET(), cents), redeem: (code, info) => require('./lib/promo').redeem(db, code, CAL.todayET(), info) });
const promoTries = new Map();
/* the walk-in payment link (row 332): what it needs from the roster, Stripe, the mail and the texts */
/* a late make-up request: who is told (lib/makeupreq.js) */
function mkrDeps(db) { return { tell: (email, text) => TEAM.direct(db, email, text), tellDesk: (text) => NOTIFY.slack(db, 'desk', '*Make-up request*', [text]), tellFamily: (email, m) => schedDeps(db).tellFamily(email, m) }; }
function walkDeps(db, stripe) {
  return {
    contact: async (w) => { if (!w || w.guest || !w.pid) return {}; const [p, c, m] = await Promise.all([db.doc('players/' + w.pid).get(), db.doc(`players/${w.pid}/private/contact`).get(), db.doc(`players/${w.pid}/private/sms`).get()]); const pl = p.exists ? (p.data() || {}) : {}; const ct = c.exists ? (c.data() || {}) : {}; const sm = m.exists ? (m.data() || {}) : {};
      return { email: ct.email || '', phone: sm.phone || ct.phone || '', name: ct.guardian || '', optIn: sm.optIn === true && ct.optOut !== true, program: (pl.enroll && pl.enroll.program) || (pl.sport === 'soccer' ? 'soccer' : pl.sport === 'fitness' ? 'fitness' : '') }; },
    card: (email) => S.cardOnFile(stripe, email),
    /* billed in the app? the owners' switch for the family, or for a program one of its players is in (the rule of brief c-5) */
    inApp: async (email) => { const set = await FAMILY.inAppSettings(db); if (set.inApp.families[String(email || '').toLowerCase()] === true) return true; try { const found = await FAMILY.findPlayers(db, stripe, email); return (found.players || []).some((p) => FAMILY.billedInApp(set, p, email)); } catch (e) { return false; } },
    mail: (m) => MAIL.send(db, m),
    text: (to, body) => NOTIFY.text(db, to, body),
    tell: async (email, m) => { try { await PUSH.send(db, [email], m); } catch (e) { /* no phone on */ } try { await NOTICES.personal(db, email, m); } catch (e) { /* the bell misses one line */ } },
    tellDesk: (lines) => NOTIFY.slack(db, 'desk', '*Walk-ins* — drop-ins charged this evening', lines, { team: 'billing' }),
    /* the evening charge of a drop-in walk-in: the catalog price, checked against Stripe; the App Testing family pays the small test amount */
    charge: async (x) => { const { price } = await S.oneTimeLine(stripe, x.lookup); const amount = x.test ? x.testCents : price.unit_amount;
      const pi = await stripe.paymentIntents.create({ amount, currency: 'usd', customer: x.customer, payment_method: x.pm, payment_method_types: ['card'], off_session: true, confirm: true, description: String(x.description).slice(0, 1000), metadata: x.meta, receipt_email: x.email }, { idempotencyKey: x.key });
      return { id: pi.id, status: pi.status, amount: pi.amount }; },
    session: (sid) => stripe.checkout.sessions.retrieve(sid),
    makeSession: async (x) => { const { price } = await S.oneTimeLine(stripe, x.lookup); let customer = null; if (x.email) { try { customer = await S.findOrCreateCustomer(stripe, { email: x.email, name: x.parent, phone: x.phone }); } catch (e) { customer = null; } }
      return CHECKOUT.openCheckout(stripe, Object.assign(customer ? { customer: customer.id, customer_update: { name: 'auto', address: 'auto' } } : { customer_creation: 'always' }, { mode: 'payment', line_items: [{ price: price.id, quantity: 1 }], payment_method_types: ['card'],
        payment_intent_data: { description: String(x.description).slice(0, 1000), metadata: x.meta, setup_future_usage: 'off_session' }, invoice_creation: { enabled: true, invoice_data: { description: String(x.description).slice(0, 1500), metadata: x.meta } }, metadata: x.meta,
        success_url: `${CHECKOUT.SITE}/api/pay/walkin/done?s={CHECKOUT_SESSION_ID}`, cancel_url: `${CHECKOUT.SITE}/api/pay/walkin?w=${encodeURIComponent(x.wid)}&k=back` })); }
  };
}
const DAYCHANGE = require('./lib/daychange');
const RENEWALS = require('./lib/renewals');

const STRIPE_SECRET_KEY = defineSecret('STRIPE_SECRET_KEY');
const REGION = 'us-central1';
const SITE = CHECKOUT.SITE;

function mode(key) { return /^(sk|rk)_live_/.test(key || '') ? 'live' : 'test'; }
/* R-030: an Admin action that succeeds is written to the activity log before the answer leaves (res.__audit is set for Admin POSTs only);
   a log that cannot be written never blocks the answer. */
function send(res, status, body) {
  const out = () => res.status(status).set('Cache-Control', 'no-store').set('X-Content-Type-Options', 'nosniff').json(body);
  if (res.__audit && status >= 200 && status < 300) { const a = res.__audit; res.__audit = null; return Promise.resolve().then(() => a(body)).catch(() => {}).then(out); }
  return out();
}
function fail(res, e) {
  const status = e.status || (e.type === 'StripeInvalidRequestError' ? 400 : 500);
  if (status >= 500) logger.error('api error', { message: e.message, stack: e.stack });
  else logger.warn('api refused', { code: e.code, message: e.message });
  send(res, status, { error: S.publicError(e, res.req && res.req.path).code, message: status >= 500 && !e.status ? 'Something went wrong on our side. Nothing was charged. Please try again or call the front desk at (561) 403-0008.' : S.publicError(e, res.req && res.req.path).message });
}
function allowOrigin(req, res) {
  const o = String(req.headers.origin || '');
  if (o === SITE || /^https:\/\/proworld-coach-portal(--[a-z0-9-]+)?\.web\.app$/.test(o) || /^http:\/\/localhost(:\d+)?$/.test(o)) {
    res.set('Access-Control-Allow-Origin', o).set('Vary', 'Origin').set('Access-Control-Allow-Headers', 'Content-Type, Authorization').set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
}
const subIdOf = (b) => { const id = S.clean(b.subscription, 60); if (!/^sub_/.test(id)) throw S.err(400, 'subscription', 'subscription id required'); return id; };
async function familyOfSub(stripe, sub) { try { const c = await stripe.customers.retrieve(S.customerId(sub.customer)); return { phone: c.phone || '', name: c.name || '' }; } catch (e) { return { phone: '', name: '' }; } }

// minInstances 1: one engine stays warm, so the first tap on Messages / Courts / Privates after a quiet spell answers in ~100 ms instead of a 3–6 s cold start (Antonio, Oct 25)
exports.api = onRequest({ region: REGION, secrets: [STRIPE_SECRET_KEY], minInstances: 1, maxInstances: 10, timeoutSeconds: 60, memory: '512MiB', cpu: 1 }, async (req, res) => {
  allowOrigin(req, res);
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  const path = req.path.replace(/\/+$/, '') || '/';
  const route = (req.method + ' ' + path).replace(/^(\w+) \/api/, '$1 ');
  const key = STRIPE_SECRET_KEY.value();
  const ctx = { db: DB.get(), mode: mode(key) };
  const log = (l) => logger.info('engine: ' + l);
  try {
    await PRICEEDIT.load(ctx.db);   // the owners' price changes, laid over the catalog (Dec 22, 2026)
    if (route === 'GET /health') return send(res, 200, { ok: true, mode: mode(key), today: CAL.todayET(), rules: CAL.RULES.version });
    if (route === 'GET /catalog') return send(res, 200, Object.assign({ mode: mode(key), rules: { version: CAL.RULES.version, bill_day: CAL.RULES.bill_day, late: CAL.RULES.late_policy, terms: CAL.RULES.terms, breaks: CAL.RULES.breaks } }, await S.sellableCamps(() => S.stripeFor(key), CAT.publicCatalog(CAL.todayET(), CAL.firstCampDay()))));
    // A parent signs in with six digits sent to their e-mail (lib/signin.js) — the sign-in that works inside the App Store app.
    /* Open sign-up (Nov 21, 2026): a profile without a child. The page then asks for the six-digit code like any sign-in. */
    if (route === 'POST /family/signup') {
      const db = ctx.db; const out = await CLIENT.signup(db, req.body || {}, { isTeam: async (e) => (await db.collection('staff').doc(e).get()).exists,
        onFile: async (e) => { const f = await FAMILY.findPlayers(db, S.stripeFor(key), e); return !!(f && ((f.players && f.players.length) || (f.customers && f.customers.length))); },
        tellDesk: (text) => NOTIFY.slack(db, 'desk', '*New profile*', [text]) });
      log('signup: profile asked'); return send(res, 200, out);
    }
    if (route === 'POST /family/code' || route === 'POST /family/code/verify') {
      const b = req.body || {}; const db = ctx.db;
      /* by text (Dec 18, 2026): only to the mobile number on file for that e-mail: the profile's own, the contact card of a child whose
         parent e-mail is this one, or the payment account's. Never a second parent's login to the first parent's phone. */
      if (route === 'POST /family/code' && b.by === 'text') {
        const stripeC = S.stripeFor(key); let found = null; const look = async (e) => (found = found || await FAMILY.findPlayers(db, stripeC, e));
        const out = await SIGNIN.startText(db, {
          isTeam: async (e) => (await db.collection('staff').doc(e).get()).exists,
          onFile: async (e) => { if (await CLIENT.get(db, e)) return true; const f = await look(e); return !!(f && ((f.players && f.players.length) || (f.customers && f.customers.length))); },
          phoneOf: async (e) => { const cl = await CLIENT.get(db, e); if (cl && cl.phone) return cl.phone; const f = await look(e);
            for (const p of (f && f.players) || []) { try { const c = await db.doc(`players/${p.id}/private/contact`).get(); const d = c.exists ? (c.data() || {}) : {}; if (String(d.email || '').trim().toLowerCase() === e && d.phone) return d.phone; } catch (x) { /* next */ } }
            const cu = ((f && f.customers) || []).find((x) => x && x.phone && String(x.email || '').trim().toLowerCase() === e); return cu ? cu.phone : ''; },
          text: (to, body) => NOTIFY.text(db, to, body)
        }, b.email);
        log('signin: code asked by text'); return send(res, 200, out);
      }
      if (route === 'POST /family/code') {
        const out = await SIGNIN.start(db, {
          isTeam: async (e) => (await db.collection('staff').doc(e).get()).exists,
          onFile: async (e) => { if (await CLIENT.get(db, e)) return true; const f = await FAMILY.findPlayers(db, S.stripeFor(key), e); return !!(f && ((f.players && f.players.length) || (f.customers && f.customers.length) || (Array.isArray(f) && f.length))); },
          mail: (m) => MAIL.send(db, m)
        }, b.email);
        log('signin: code asked'); return send(res, 200, out);
      }
      const out = await SIGNIN.finish(db, { login: SIGNIN.firebaseLogin }, b.email, b.code);
      log('signin: code accepted'); return send(res, 200, out);
    }
    if (route === 'POST /quote') { const b = req.body || {}; const q = CHECKOUT.monthlyQuote(S.clean(b.program, 40), S.clean(b.plan, 40), S.clean(b.start, 10)); return send(res, 200, { lines: q.lines, dueCents: q.dueCents, then: q.then, startLabel: q.startLabel, start: q.start, anchor: q.anchor, next: q.next, program: q.program.name, plan: q.plan.label }); }
    if (route === 'POST /custom-request') { const out = await FAMILY.customRequest(ctx.db, req.body || {}); logger.info('custom program request', { id: out.id || '' }); return send(res, 200, { ok: true }); }
    if (route === 'POST /checkout') {
      const stripe = S.stripeFor(key); const b = req.body || {};
      const out = b.kind === 'monthly' ? await CHECKOUT.createMonthlySession(stripe, b, Object.assign({}, await siblingOpts(ctx.db), { promo: promoOpts(ctx.db) })) : await CHECKOUT.createOneTimeSession(stripe, b, Object.assign({}, await siblingOpts(ctx.db), { promo: promoOpts(ctx.db) }));
      logger.info('checkout session', { id: out.id, kind: b.kind, program: b.program, by: b.by || 'enroll' });
      try { if (out.id) await MEDIA.stash(ctx.db, out.id, b.media, b.parent); } catch (e) { logger.error('marketing answer not kept', { id: out.id }); }
      try { if (out.id) await CARE.stash(ctx.db, out.id, b.care); } catch (e) { logger.error('care note not kept', { id: out.id }); }   // F-24: waits for the payment, then goes on the player
      if (out.trial) {                                                          // a free session: no Stripe session to come back for — the try-out is filed now
        try { out.tryout = (await ROSTER.recordTrial(ctx.db, out.trial, { log, mode: ctx.mode })).tryout; } catch (e) { logger.error('trial not filed', { message: e.message }); }
        delete out.trial;
      }
      return send(res, 200, out);
    }
    /* R-048: a shared clip plays through the engine with a signed two-hour link (lib/clips.js); no sign-in, a <video> cannot send one */
    if (/^(GET|HEAD) \/clip\/[A-Za-z0-9]{6,40}$/.test(route)) return require('./lib/clips').serve(ctx.db, req, res, route.replace(/^\w+ \/clip\//, ''), { log: (e) => logger.warn('clip not served', { message: e && e.message }) });
    if (route === 'GET /pay/walkin' || route === 'GET /pay/walkin/done') {
      /* the walk-in payment link (row 332): a parent taps it from the e-mail; no sign-in. It opens Stripe's page, never charges by itself. */
      const stripe = S.stripeFor(key); const html = (st, t, l) => res.status(st).set('Cache-Control', 'no-store').set('X-Content-Type-Options', 'nosniff').type('html').send(WALKPAY.page(t, l));
      try {
        if (route === 'GET /pay/walkin/done') { const sid = String(req.query.s || ''); if (!/^cs_[A-Za-z0-9_]{5,200}$/.test(sid)) return html(404, 'Link not valid', 'Call Admin at (561) 403-0008.'); const out = await WALKPAY.settle(ctx.db, await stripe.checkout.sessions.retrieve(sid));
          return out.paid ? html(200, 'Paid. Thank you', (out.name ? out.name.split(' ')[0] + "'s" : 'The') + ' session is paid and your card is saved for next time.') : html(200, 'Not paid yet', 'The payment did not finish. Tap the link in the e-mail to try again.'); }
        if (String(req.query.k || '') === 'back') return html(200, 'Not paid yet', 'Nothing was charged. Tap the link in the e-mail when you are ready.');
        const out = await WALKPAY.open(ctx.db, String(req.query.w || ''), String(req.query.k || ''), walkDeps(ctx.db, stripe));
        if (out.paid) return html(200, 'Already paid', 'This session is paid. Thank you.');
        res.set('Cache-Control', 'no-store'); return res.redirect(303, out.url);
      } catch (e) { logger.warn('walk-in link', { message: e && e.message }); return html(e && e.status === 404 ? 404 : 409, 'We could not open this', (e && e.status && e.message) || 'Please call Admin at (561) 403-0008.'); }
    }
    if (route === 'GET /checkout/status') { const stripe = S.stripeFor(key); const st = await CHECKOUT.sessionStatus(stripe, String(req.query.s || ''), log, ctx);
      /* a paid Checkout that used a promo code counts one use, once (the thank-you page can be opened again) */
      if (st && st.promo && (st.paymentStatus === 'paid' || (st.status === 'complete' && st.paymentStatus === 'no_payment_required'))) { try { const ref = ctx.db.doc('promoUses/' + String(req.query.s).slice(0, 200)); if (!(await ref.get()).exists) { await ref.set({ code: st.promo, at: Date.now() }); await promoOpts(ctx.db).redeem(st.promo, { player: st.player, email: st.email }); } } catch (e) { logger.warn('promo use not counted', { message: e && e.message }); } }
      return send(res, 200, st); }
    if (route === 'POST /promo/check') {
      /* the code box on /enroll: does the code work today, and what is left to pay. Guessing is slowed: 15 tries in ten minutes per visitor. */
      const b = req.body || {}; const ip = String(req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0] || 'x'); const now = Date.now(); const t = (promoTries.get(ip) || []).filter((x) => now - x < 600000); t.push(now); promoTries.set(ip, t); if (promoTries.size > 5000) promoTries.clear();
      if (t.length > 15) return send(res, 429, { ok: false, message: 'Too many tries. Wait ten minutes, or ask Admin.' });
      if (b.kind === 'trial') return send(res, 200, { ok: false, message: 'The trial session is free already.' });
      /* a semester (owners, Dec 20, 2026: a code may apply to anything): the code is checked here, the amount is worked out at payment, after the days-left price and the sibling discount */
      if (b.kind === 'semester') { const r = await promoOpts(ctx.db).check(S.clean(b.code, 30), null); if (!r.ok) return send(res, 200, { ok: false, message: r.message }); return send(res, 200, { ok: true, monthly: true, code: r.code, words: r.words, kind: r.kind, value: r.value, lasts: 'once', lastsWords: 'taken off this payment; the payment page shows the amount' }); }
      if (b.kind === 'monthly') { const r = await promoOpts(ctx.db).check(S.clean(b.code, 30), null); if (!r.ok) return send(res, 200, { ok: false, message: r.message }); const lasts = r.lasts === 'always' ? 'always' : 'once'; return send(res, 200, { ok: true, monthly: true, code: r.code, words: r.words, kind: r.kind, value: r.value, lasts, lastsWords: lasts === 'always' ? 'on every charge of this plan' : 'on the first payment only' }); }
      let cents = 0; for (const it of (Array.isArray(b.items) ? b.items.slice(0, 10) : [])) { const line = CAT.oneTimeLines()[S.clean(it.lookup, 80)]; if (!line || line.kind === 'trial' || line.kind === 'semester') return send(res, 200, { ok: false, message: CHECKOUT.PROMO_ONLY.replace(' Nothing was charged.', '') }); cents += Math.round(line.price * 100) * Math.max(1, Math.min(20, parseInt(it.qty, 10) || 1)); }
      if (!(cents > 0)) return send(res, 200, { ok: false, message: 'Pick what you are buying first.' });
      const r = await promoOpts(ctx.db).check(S.clean(b.code, 30), cents);
      if (!r.ok) return send(res, 200, { ok: false, message: r.message });
      if (r.payCents < 50) return send(res, 200, { ok: false, message: 'With this code nothing is left to pay. Ask Admin to book it.' });
      return send(res, 200, { ok: true, code: r.code, words: r.words, offCents: r.offCents, payCents: r.payCents, cents });
    }

    /* the code of the other repositories, sent by their own backup workflow and proven by GitHub's signed token (lib/codedrop.js) */
    if (route === 'POST /backup/code/start') { const out = await require('./lib/codedrop').start(req.headers || {}); logger.info('code backup upload opened', { file: out.file }); return send(res, 200, out); }
    if (route === 'POST /backup/code') { const out = await require('./lib/codedrop').take(req.headers || {}, req.rawBody); logger.info('code backup taken', out); return send(res, 200, out); }

    if (route === 'POST /sms/webhook') {
      // JustCall calls this for texts on the academy's line: STOP / START from a family flips their consent, delivery updates land on the log
      const out = await SMS.webhook(ctx.db, req.headers || {}, req.body || {});
      logger.info('sms webhook', out);
      if (/^reply kept/.test(String(out.did || '')) && Array.isArray(out.players) && out.players.length) {
        // a family wrote back: the coach's inbox row and their Slack (Nov 4); the body is trusted because the signature was
        const d = (req.body && req.body.data) || {}; const text = String((d.sms_info && d.sms_info.body) || d.body || '');
        try { const r = await COACHTEXT.onReply(ctx.db, { players: out.players, text, phone: SMS.e164(d.contact_number || ''), line: SMS.e164(d.justcall_number || '') }); logger.info('coach reply', r); } catch (e) { logger.warn('coach reply not told', { message: e.message }); }
      }
      return send(res, 200, { ok: true, did: out.did });
    }

    /* the one brain, for the website's assistant: the same text Ask ProWorld reads, with the roster key (Nov 21, 2026) */
    if (route === 'GET /brain') { await FEED.requireKey(ctx.db, req); const today = require('./lib/calendar').todayET(); const b = await BRAIN.get(ctx.db); return send(res, 200, { text: BRAIN.text(b, today), at: b.at, today }); }
    if (route === 'POST /brain/log') { await FEED.requireKey(ctx.db, req); const lb = req.body || {}; return send(res, 200, await BRAIN.note(ctx.db, { q: ASSISTANT.scrub(lb.q, []), channel: lb.channel, handed: lb.handed === true, confidence: lb.confidence })); }
    if (route === 'POST /brain/open') { await FEED.requireKey(ctx.db, req); return send(res, 200, await BRAIN.wonder(ctx.db, ASSISTANT.scrub((req.body || {}).q, []), 'web', (req.body || {}).confidence)); }
    /* dictation (Nov 22, 2026): anyone signed in, the team or a family; the recording is read and not kept (lib/dictate.js) */
    if (route === 'GET /dictate/ready' || route === 'POST /dictate') { const w = (await ADMIN.requireStaff(req).catch(() => null)) || await FAMILY.requireFamily(req);
      if (route === 'GET /dictate/ready') return send(res, 200, { ready: await DICTATE.ready(ctx.db) });
      const out = await DICTATE.transcribe(ctx.db, w, req.body || {}); logger.info('dictate', { chars: out.text.length }); return send(res, 200, out); }
    if (route === 'GET /roster') {
      // the roster feed for the concierge and the morning digest — read-only, one key, set by an owner on the backend
      await FEED.requireKey(ctx.db, req);
      return send(res, 200, await FEED.roster(ctx.db));
    }

    if (path.startsWith('/api/family/')) {
      // the family portal: a signed-in parent sees their own players, attendance, reports and bills — nothing else
      const stripe = S.stripeFor(key); const b = req.body || {};
      /* the invoice a parent made for themselves (Nov 22, 2026): the link is the key, for fifteen minutes, so a phone opens it like any file */
      { const m = /^GET \/family\/invoice\/([a-f0-9]{48})\.pdf$/.exec(route);
        if (m) { const ref = ctx.db.doc('familyInvoiceLinks/' + m[1]); const snap = await ref.get(); const x = snap.exists ? snap.data() || {} : null;
          if (!x || !(x.exp > Date.now())) throw S.err(410, 'expired', 'That link has expired. Open Billing and download it again.');
          const found = await FAMILY.findPlayers(ctx.db, stripe, x.email); const names = {}; (found.players || []).forEach((p) => { names[p.id] = p.name; });
          const act = await BILLING.activity(stripe, found.customers, { from: x.from, to: x.to, names });
          const buf = await BILLING.pdf({ name: x.name || (found.customers[0] && found.customers[0].name) || '', email: x.email, from: x.from, to: x.to, what: x.what, player: x.player, items: BILLING.pick(act.items, x), today: CAL.todayET() });
          res.set('Content-Type', 'application/pdf'); res.set('Content-Disposition', `inline; filename="ProWorld-invoice-${x.from}-to-${x.to}.pdf"`); res.set('Cache-Control', 'private, no-store'); return res.status(200).send(buf); } }
      /* An owner in a client's account (Nov 22, 2026 — "coming in as an owner, taking that view… it has to be identical": what the
         client sees, does and receives). The page sends the player's id in X-View-Family with the owner's own sign-in; the engine
         looks the family's e-mail up itself, and from there every route runs as that family: book, mark a day, pay with the card
         on file, write to Admin, ask the assistant. It is real: the family's card is charged and the family gets the confirmations.
         Each thing done is logged with the owner's e-mail. One thing stays the owner's own: this phone is not registered for the
         family's notifications. (Nov 16: the view was read-only.) */
      const viewPid = S.clean(req.headers['x-view-family'], 80); let acting = null;
      if (viewPid) {
        const o = await ADMIN.requireStaff(req).catch(() => null);
        if (o && (o.owner || o.viewFamilies === true)) {
          const snap = viewPid.includes('/') ? null : await ctx.db.doc('players/' + viewPid + '/private/contact').get();
          const c = snap && snap.exists ? snap.data() || {} : {}; const em = String(c.email || '').trim().toLowerCase();
          if (!em) throw S.err(404, 'noemail', 'This player has no parent e-mail on file, so the family has no account to open yet.');
          if (route.indexOf(' /family/push/') > 0 && req.method === 'POST') throw S.err(403, 'viewing', 'Notifications stay on the family\'s own phones. Your phone is not added to this account.');
          acting = { email: em, name: String(c.guardian || ''), by: o.email, readOnly: !o.owner };
          /* an administrator with the tick only looks: nothing is changed, booked, sent or charged from that view (Antonio, Dec 21, 2026) */
          if (acting.readOnly && req.method !== 'GET' && !/^POST \/family\/(court\/slots|court\/list|private\/slots|private\/courts|progress|coaches|attendance)$/.test(route)) throw S.err(403, 'readonly', 'You are looking at this family\'s page. It is read only: nothing is changed from here.');
          logger.info(req.method === 'GET' ? 'view as client' : 'acting as client', { by: o.email, player: viewPid, route });
        }
      }
      /* The picker on the family page (Antonio, Dec 21, 2026): an owner, or an administrator with the tick, finds a player by name and opens
         that family's page. An empty search only answers whether this sign-in may. Names only: no contact details leave the engine here. */
      if (route === 'POST /family/view/find') {
        const o = await ADMIN.requireStaff(req).catch(() => null);
        if (!(o && (o.owner || o.viewFamilies === true))) return send(res, 200, { can: false, players: [] });
        const q = S.clean((req.body || {}).q, 40).toLowerCase(); if (q.length < 2) return send(res, 200, { can: true, readOnly: !o.owner, players: [] });
        const snap = await ctx.db.collection('players').get(); const out = [];
        snap.docs.forEach((d) => { const x = d.data() || {}; if (x.status === 'finished' && !o.owner) return; if (String(x.name || '').toLowerCase().includes(q)) out.push({ id: d.id, name: String(x.name || '') + (x.status === 'finished' ? ' (finished)' : ''), group: String(x.group || '') }); });
        out.sort((a, b) => (a.name < b.name ? -1 : 1));
        logger.info('family view search', { by: o.email, found: out.length });
        return send(res, 200, { can: true, readOnly: !o.owner, players: out.slice(0, 12) });
      }
      const who = acting ? { email: acting.email, name: acting.name } : await FAMILY.requireFamily(req);
      /* Pause my account · Delete my account: the family's own choice, never an owner's from the view as the client. While it is closed
         nothing else answers but the page that opens it again. */
      const closed = await CLOSING.get(ctx.db, who.email);
      if (/ \/family\/(close|reopen|close\/paid)$/.test(route)) {
        /* an owner in the family's account: opens it again when the other parent calls, and marks a private paid at the desk. Never closes it. */
        if (acting && route === 'POST /family/close') throw S.err(403, 'viewing', 'Only the family pauses or deletes its account.');
        if (route === 'POST /family/close/paid') { if (!acting || acting.readOnly) throw S.err(403, 'owner', 'Owners only.'); const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email); const c = await CLOSING.check(ctx.db, stripe, who, players || [], closeDeps(ctx.db)); if (!c.blocks.some((x) => x.private && x.private === b.id)) throw S.err(404, 'private', 'That lesson is not open on this account.'); const out = await CLOSING.settlePrivate(ctx.db, b.id, acting.by); logger.info('private marked paid by hand', { by: acting.by, id: b.id }); return send(res, 200, out); }
        if (route === 'POST /family/reopen') { const out = await CLOSING.reopen(ctx.db, who, closeDeps(ctx.db), acting ? acting.by : ''); FAMILY.forgetParents(); return send(res, 200, out); }
        const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email);
        if (route === 'GET /family/close') { const c = await CLOSING.check(ctx.db, stripe, who, players || [], closeDeps(ctx.db)); return send(res, 200, { blocks: c.blocks, kids: c.own.map((p) => p.name), shared: c.shared.map((p) => p.name), days: CLOSING.WAIT_DAYS, years: CLOSING.KEEP_YEARS }); }
        if (route === 'POST /family/close') { const out = await CLOSING.close(ctx.db, stripe, who, b, players || [], closeDeps(ctx.db)); FAMILY.forgetParents(); logger.info('family closed its account', { state: out.closed.state }); return send(res, 200, out); }
      }
      if (closed) { if (route === 'GET /family/me') return send(res, 200, { mode: mode(key), known: true, viewing: !!acting, closed: CLOSING.shape(closed), email: who.email, name: closed.name || who.name || '', today: CAL.todayET(), players: [], people: [] }); throw S.err(409, 'closed', closed.state === 'paused' ? 'Your account is paused. Open it again first.' : 'Your account is being deleted.'); }
      if (route === 'GET /family/me') { const out = await FAMILY.me(ctx.db, stripe, who); const cl = await CLIENT.get(ctx.db, who.email);
        /* a profile without a child is known too; `member` says an academy family; `courtFree` says courts cost this family nothing (a membership setting, off by default), `people` are the adults on the account */
        return send(res, 200, Object.assign({ mode: mode(key) }, acting ? { viewing: true } : {}, out, { terms: await TERMS.status(ctx.db, who.email).catch((e) => { logger.error('agreement status failed', { message: e.message }); return null; }), media: await MEDIA.forFamily(ctx.db, out.players).catch(() => ({ no: {} })), member: (out.players || []).some((p) => p.status !== 'finished'), known: out.known || !!cl, people: await (async () => { const ppl = await familyPeople(ctx.db, who.email, out.players); if (!ppl.length) return ppl; /* an adult's own privates, so they show on Home with Cancel (F-48, Dec 15, 2026) */ const pv = await COACHCAL.familyList(ctx.db, ppl.map((x) => x.id), CAL.todayET()); return ppl.map((x) => Object.assign({}, x, { privates: pv.filter((v) => v.pid === x.id).map((v) => ({ date: v.date, time: v.time, coach: v.coach, id: v.id, ref: v.ref || '', kind: v.kind || '', court: v.court || '' })).sort((m, n) => String(m.date).localeCompare(String(n.date))) })); })(), profile: cl ? { name: cl.name || '', phone: cl.phone || '', photo: cl.photo || '', quiet: cl.quiet === true } : null, name: (cl && cl.name) || out.name || '', courtCents: SCHED.RENT.hourCents, privatePrice: COACHCAL.priceOf(60), courtFree: await SCHED.rentFree(ctx.db, (out.players || []).some((p) => p.status !== 'finished'), cl), courts: await SCHED.rentMine(ctx.db, String(who.email || '').toLowerCase(), CAL.todayET()), ask: await ASSISTANT.ready(ctx.db), happy: acting ? { due: false } : await HAPPY.due(ctx.db, who.email, CAL.todayET(), (out.players || []).some((p) => p.status !== 'finished'), Date.now()).catch(() => ({ due: false })) })); }
      /* F-100: the enrollment page, opened by a signed-in parent, fills in the family and offers its children */
      if (route === 'GET /family/enroll') { const info = await FAMILY.enrollInfo(ctx.db, stripe, who, { profileName: ((await CLIENT.get(ctx.db, who.email)) || {}).name || '', siblingPercent: CHECKOUT.siblingPercent(await siblingOpts(ctx.db)) }); let cardInfo = null; if (info.card) { try { const c = await S.cardOnFile(stripe, info.parent.email === who.email ? who.email : ''); if (c) cardInfo = { brand: c.brand, last4: c.last4 }; } catch (e) { cardInfo = null; } } return send(res, 200, Object.assign(info, { cardInfo })); }
      /* enrolling with the card on file, in one tap (Dec 17, 2026): the signed-in e-mail is the payer, whatever the form says */
      if (route === 'POST /family/enroll/pay') {
        const body = Object.assign({}, b, { parent: Object.assign({}, b.parent || {}, { email: who.email }) });
        if (body.kind !== 'monthly' && body.kind !== 'items') throw S.err(400, 'kind', 'This is paid on the secure payment page.');
        if (acting) throw S.err(403, 'viewing', 'Viewing as the client: a card is not charged from here.');
        const card = await S.cardOnFile(stripe, who.email);
        const out = body.kind === 'items' ? await CHECKOUT.payOneTimeOnFile(stripe, body, card, { promo: promoOpts(ctx.db) }) : await CHECKOUT.payMonthlyOnFile(stripe, body, Object.assign({}, await siblingOpts(ctx.db), { promo: promoOpts(ctx.db) }), card);
        logger.info('enroll paid with the card on file', { id: out.id, program: S.clean(b.program, 40), by: who.email, cents: out.paid });
        const ans = { ok: true, status: 'complete', paid: out.paid, player: out.player, enrollment: out.enrollment || null, what: out.what || '', lines: body.kind === 'items' ? out.quote.lines : undefined, card: out.card, quote: out.quote };
        try { await MEDIA.stash(ctx.db, out.session.id, b.media, { name: (b.parent || {}).name, email: who.email }); } catch (e) { logger.error('marketing answer not kept', { id: out.id }); }
        try { await CARE.stash(ctx.db, out.session.id, b.care); } catch (e) { logger.error('care note not kept', { id: out.id }); }
        try { const rec = await ROSTER.record(ctx.db, stripe, out.session, out.sub, { log, mode: ctx.mode }); if (rec) ans.roster = { player: rec.player || null, created: !!rec.created }; await SMS.consentFromSession(ctx.db, out.session, rec); }
        catch (e) { ans.rosterError = e.message; logger.error('enroll on file: roster not filed', { id: out.id, message: e.message }); }
        return send(res, 200, ans);
      }
      /* notifications for the parents (Nov 22, 2026): the list behind the bell and the switches. An owner looking at the account sees the list; it is not marked read for the family. */
      /* billing a family reads by itself (Nov 22, 2026): every payment line by line, an invoice as a PDF, and a backup card */
      if (route === 'GET /family/billing' || route === 'POST /family/billing/invoice' || route.startsWith('POST /family/card/backup')) {
        const found = await FAMILY.findPlayers(ctx.db, stripe, who.email); const names = {}; (found.players || []).forEach((p) => { names[p.id] = p.name; });
        if (route === 'GET /family/billing') { const act = await BILLING.activity(stripe, found.customers, { names }); const why = await REFUNDS.reasons(ctx.db, who.email); (act.items || []).forEach((x) => { if (x.refunded && why[x.id]) x.why = why[x.id].map((w) => w.reason).filter(Boolean).join(' · ').slice(0, 400); }); return send(res, 200, Object.assign(act, { cards: await BILLING.cards(stripe, found.customers), cats: BILLING.CATS })); }
        if (route === 'POST /family/billing/invoice') return send(res, 200, await BILLING.link(ctx.db, { email: who.email, name: BILLING.payerName(await CLIENT.get(ctx.db, who.email), who, found.customers) }, b, CAL.todayET()));   // F-79: the parent's own name, not the name on the card
        const fn = route.split('/').pop();
        const out = fn === 'backup' ? await BILLING.backupStart(stripe, found.customers, b, ROSTER.SITE) : fn === 'confirm' ? await BILLING.backupConfirm(stripe, found.customers, b) : fn === 'remove' ? await BILLING.backupRemove(stripe, found.customers, b) : fn === 'swap' ? await BILLING.backupSwap(stripe, found.customers, b) : null;
        if (!out) throw S.err(404, 'route', 'Not found.');
        logger.info('family backup card ' + fn, { by: acting ? acting.by : who.email }); return send(res, 200, out);
      }
      if (route === 'POST /family/news/signup') { const found = await FAMILY.findPlayers(ctx.db, stripe, who.email); const out = await NEWS.signup(ctx.db, who, b, found.players || []); logger.info('event sign-up', { by: acting ? acting.by : who.email, on: out.on, date: out.date }); return send(res, 200, out); }
      if (route === 'GET /family/notices') return send(res, 200, await NOTICES.forFamily(ctx.db, who.email));
      if (route === 'POST /family/notices/read') return send(res, 200, acting ? { ok: true } : await NOTICES.markRead(ctx.db, who.email));
      if (route === 'POST /family/notices/prefs') { const out = await NOTICES.setPrefs(ctx.db, who.email, b); logger.info('family notices prefs', { by: acting ? acting.by : who.email }); return send(res, 200, out); }
      if (route === 'POST /family/portal') return send(res, 200, await FAMILY.portal(stripe, who, ctx.db));
      /* Ask ProWorld (Nov 21, 2026): a question about the one player selected; the answer may carry a card the parent confirms (lib/assistant.js) */
      if (route === 'POST /family/ask/forget') { const found = await FAMILY.findPlayers(ctx.db, stripe, who.email); return send(res, 200, await ASSISTANT.forget(ctx.db, who, (found.players || []).concat(await familyPeople(ctx.db, who.email, found.players)))); }
      if (route === 'POST /family/ask') { const found = await FAMILY.findPlayers(ctx.db, stripe, who.email); const players = (found.players || []).concat(await familyPeople(ctx.db, who.email, found.players));
        /* an owner looking as a client is told why the model call failed (F-56); a family never is */
        let out; try { out = await ASSISTANT.ask(ctx.db, who, b, players); } catch (e) { if (acting && e && e.detail) e.message = `${e.message} [Owners only: ${e.detail}]`; throw e; }
        logger.info('family ask', { card: out.card ? out.card.type : '' }); return send(res, 200, out); }
      if (route === 'POST /family/request') {
        const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email);
        const out = await FAMILY.request(ctx.db, who, b, players);
        /* a make-up request goes to the director of the program at once (owners, Dec 20, 2026; lib/makeupreq.js, Coaches and Admin lane) */
        if (out.kind === 'makeup' && out.id) { try { await require('./lib/makeupreq').route(ctx.db, out.id, mkrDeps(ctx.db)); } catch (e) { logger.warn('make-up request not routed', { message: e && e.message }); } }
        logger.info('family request', { by: who.email, kind: out.kind, id: out.id });
        return send(res, 200, out);
      }
      /* the schedule and the messages of the client account (Nov 17, 2026): days away and make-up days; a chat with the player's
         coaches or with Admin */
      if (route === 'POST /family/account') { const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email); const out = await FAMILY.account(ctx.db, who, b, players); logger.info('family account', { by: who.email, action: S.clean(b.action, 20) }); return send(res, 200, out); }
      // F-24, Dec 17: the parent reads and changes the emergency contact and the note of a child of theirs. Nothing of it is logged.
      /* R-059: the family changes a child's training days by itself, from the 1st of next month. { player, look:true } reads the days,
         the room and the prices; { player, days } makes the change (nothing is charged; lib/daychange.js). Not for a member of the team
         looking at a family's page. */
      if (route === 'POST /family/daychange') { const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email); const pl = (players || []).find((x) => x.id === S.clean(b.player, 60)); if (!pl) return send(res, 404, { error: 'player', message: 'Which player?' });
        const dd = { capacityOf: FAMILY.capacityOf }; if (b.look === true) return send(res, 200, await DAYCHANGE.options(ctx.db, pl, CAL.todayET(), dd));
        if (acting) return send(res, 403, { error: 'viewing', message: 'Only the family changes its days here.' });
        const tf = schedDeps(ctx.db).tellFamily; const out = await DAYCHANGE.change(stripe, ctx.db, who, pl, b, CAL.todayET(), Object.assign(dd, { tellFamily: (title, text) => tf(who.email, { push: { title, body: NOTICES.pushBody(text), url: '/family', tag: 'plan' }, subject: 'ProWorld: ' + title, text: text + '\n\nProWorld Academy' }), tellDesk: (text) => NOTIFY.slack(ctx.db, 'desk', '*Training days changed by the family*', [text]) }));
        FEED.forget(); FAMILY.forgetParents(); logger.info('family day change', { by: who.email, player: pl.id, days: (out.days || []).join(','), back: !!out.back }); return send(res, 200, out); }
      /* R-040 / R-042 / R-049 (Dec 18, 2026): what the coach wrote, for the child's card on Home. A weekly note shows as soon as the coach
         saved it (owner, Dec 18: "show the notes on the app only, and only when the coach hits submit"). The report card of R-042 was dropped by the owner the
         same day; it is not sent to a family's page. Read only. */
      if (route === 'POST /family/progress') { const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email); const pl = (players || []).find((x) => x.id === S.clean(b.player, 60)); if (!pl) return send(res, 404, { error: 'player', message: 'Which player?' });
        const WN = require('./lib/weeknote');
        /* R-048: the clip a coach attached to the note (a share link; PR 352). It goes to the family only if it still passes the coach side's own check (https, one of the known video hosts) */
        const clipOk = (v) => { try { return WN.clipOf(v) || ''; } catch (e) { return ''; } };
        const notes = (await WN.forPlayer(ctx.db, pl.id, 6)).map((n) => ({ at: n.at || 0, week: n.week, worked: n.worked, win: n.win, next: n.next, clip: clipOk(n.clip), coach: String(n.coach || n.byName || '').trim().split(/\s+/)[0] || '' }));
        /* No report card (owner, Dec 18, 2026: "we don't need these. Delete the report card."): the family's page gets the weekly notes only. */
        /* R-046: the progress timeline, by age (lib/timeline.js): the notes, the reports sent to the family, the attendance marks, the start */
        let timeline = null;
        try {
          const [pd, cd, mk, all, reps] = await Promise.all([ctx.db.doc('players/' + pl.id).get(), ctx.db.doc(`players/${pl.id}/private/contact`).get(), ctx.db.collection('coachMarks').where('player', '==', pl.id).get(), WN.forPlayer(ctx.db, pl.id, 52), FAMILY.reports(ctx.db, pl.id)]);
          const P = pd.exists ? (pd.data() || {}) : {}; const C = cd.exists ? (cd.data() || {}) : {}; const en = P.enroll || {};
          let level = ''; try { level = require('./lib/placement').levelLabel(String(P.group || ''), P.tier) || ''; } catch (e) { level = ''; }
          timeline = require('./lib/timeline').build({ today: CAL.todayET(), program: en.program || '', dob: C.dob || '', level, joined: /^\d{4}-\d{2}-\d{2}$/.test(String(en.start || '')) ? en.start : '',
            marks: mk.docs.map((d) => d.data() || {}).map((m) => ({ date: m.date, mark: m.mark, away: m.away === true })),
            notes: all.map((n) => ({ week: n.week, worked: n.worked, win: n.win, next: n.next, coach: String(n.coach || n.byName || '').trim().split(/\s+/)[0] || '' })), reports: reps });
        } catch (e) { logger.warn('timeline not built', { player: pl.id, message: e && e.message }); }
        /* R-048: the clips a coach uploaded and shared with the family (lib/clips.js): links that run out in two hours */
        let clips = []; try { clips = await require('./lib/clips').forPlayer(ctx.db, pl.id, { log: (e) => logger.warn('clip link not made', { player: pl.id, message: e && e.message }) }); } catch (e) { clips = []; }
        return send(res, 200, { notes, timeline, clips }); }
      /* R-049: the faces of the coaches a family's page shows, and a child's attendance in an earlier month (read only) */
      if (route === 'POST /family/coaches') return send(res, 200, await require('./lib/coachface').faces(ctx.db, b.names));
      if (route === 'POST /family/attendance') { const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email); const pl = (players || []).find((x) => x.id === S.clean(b.player, 60)); if (!pl) return send(res, 404, { error: 'player', message: 'Which player?' });
        const mo = String(b.month || ''); const today = CAL.todayET(); if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(mo) || mo > today.slice(0, 7)) return send(res, 400, { error: 'month', message: 'Which month?' });
        const at = await FAMILY.attendance(ctx.db, [pl], mo + '-15'); return send(res, 200, { month: mo, attendance: at[pl.id] }); }
      /* R-051: the monthly happiness check, one tap from Home. A member of the team looking at a family's page cannot answer for it. */
      if (route === 'POST /family/happy') { if (acting) return send(res, 403, { error: 'viewing', message: 'Only the family answers this.' }); const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email); const mine = (players || []).filter((p) => p.status !== 'finished'); if (!mine.length) return send(res, 404, { error: 'player', message: 'This is for families who train with us.' });
        const hc = who.name ? null : await CLIENT.get(ctx.db, who.email); return send(res, 200, await HAPPY.save(ctx.db, { email: who.email, name: who.name || (hc && hc.name) || '' }, CAL.todayET(), b, mine.map((p) => ({ id: p.id, name: p.name, program: (p.enroll && (p.enroll.programShort || p.enroll.programName)) || p.groupLabel || '', coach: p.coach || '' })), { tellDesk: (text) => NOTIFY.slack(ctx.db, 'desk', '*Monthly check* — a low score', [text]), tellDirectors: async (coaches, text) => { const to = new Set(); for (const c of coaches) (await COACHCAL.directorsOf(ctx.db, c)).forEach((e) => to.add(e)); for (const e of to) await TEAM.direct(ctx.db, e, text); } })); }
      /* the parent accepts the current agreement, once per version (lib/terms.js, Dec 31, 2026) */
      if (route === 'POST /family/terms') {
        if (acting) throw S.err(403, 'viewing', 'Only the family accepts the agreement.');
        const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email);
        const out = await TERMS.accept(ctx.db, who, b, players || []); logger.info('agreement accepted', { version: out.version, players: (players || []).length }); return send(res, 200, out);
      }
      /* "please do not show my child in your marketing" (lib/media.js, Dec 30, 2026): the family's request, or an owner's for a family that wrote or called */
      if (route === 'POST /family/media') {
        const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email); const pl = (players || []).find((x) => x.id === S.clean(b.player, 60)); if (!pl) return send(res, 404, { error: 'player', message: 'Which player?' });
        const by = acting ? { name: 'ProWorld Academy', email: acting.by } : { name: who.name || ((await CLIENT.get(ctx.db, who.email)) || {}).name || '', email: who.email };
        const out = await MEDIA.save(ctx.db, pl.id, b.answer, by, 0, acting ? 'owner' : 'family'); logger.info('marketing request', { player: pl.id, answer: out.answer });
        try { const told = await NOTIFY.slack(ctx.db, 'desk', out.answer === 'no' ? '*Do not show in marketing*' : '*Marketing: allowed again*', [`${pl.name || pl.id}: ${out.answer === 'no' ? 'no photos, videos or name on the website, social media or ads. Take down what is up now.' : 'the request was taken back.'}`]); if (!told) logger.warn('marketing request: the Slack line was not posted; it is in the Locker Room and on the player', { player: pl.id }); } catch (e) { logger.error('marketing request: the desk was not told', { player: pl.id }); }
        return send(res, 200, out);
      }
      if (route === 'POST /family/care') { const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email); const pl = (players || []).find((x) => x.id === S.clean(b.player, 60)); if (!pl) return send(res, 404, { error: 'player', message: 'Which player?' }); if (b.save === true) { const c = await CARE.save(ctx.db, pl.id, b.care); logger.info('family care saved', { by: who.email, player: pl.id }); return send(res, 200, { ok: true, care: c }); } return send(res, 200, { ok: true, care: await CARE.read(ctx.db, pl.id) }); }
      if (route === 'POST /family/people') { const { players } = await FAMILY.findPlayers(ctx.db, stripe, who.email); const out = await FAMILY.people(ctx.db, who, b, players); logger.info('family people', { by: who.email, player: S.clean(b.player, 60), n: out.people.length }); return send(res, 200, out); }
      if (route === 'POST /family/days' || route === 'POST /family/chat' || route === 'POST /family/message') {
        /* F-84: the Admin chat needs no player, so it does not wait for the family's players to be looked up (the blank spinner) */
        const { players } = route === 'POST /family/chat' && String(b.to || '').toLowerCase() === 'admin' ? { players: [] } : await FAMILY.findPlayers(ctx.db, stripe, who.email);
        const out = route === 'POST /family/days' ? await FAMILY.days(ctx.db, who, b, players, { tell: schedDeps(ctx.db).tellFamily }).then(async (o) => { if (o && o.asked && o.id) { try { await require('./lib/makeupreq').route(ctx.db, o.id, mkrDeps(ctx.db)); } catch (e) { logger.warn('make-up request not routed', { message: e && e.message }); } } return o; }) : route === 'POST /family/chat' ? await FAMILY.chat(ctx.db, who, b, players) : await FAMILY.message(ctx.db, who, b, players);
        if (route !== 'POST /family/chat') logger.info('family ' + route.slice(13), { by: who.email, player: S.clean(b.player, 60), action: out.action || out.to || '' });
        return send(res, 200, out);
      }
      /* a court reserved from the client's calendar (Nov 20, 2026): the free times, the free courts, reserve, cancel, my courts */
      /* the profile and its people (Nov 21, 2026) */
      if (route === 'POST /family/profile') return send(res, 200, await CLIENT.save(ctx.db, who, b));
      if (route === 'POST /family/person') { const out = await CLIENT.addPerson(ctx.db, who, b); logger.info('family person added', { by: who.email }); return send(res, 200, out); }
      if (route === 'POST /family/person/remove') return send(res, 200, await CLIENT.removePerson(ctx.db, who, b));
      if (route === 'POST /family/court/slots' || route === 'POST /family/court/book' || route === 'POST /family/court/cancel' || route === 'POST /family/court/list' || route === 'POST /family/court/confirm') {
        const fn = route.split('/').pop(); const cl = await CLIENT.get(ctx.db, who.email); const fam = { email: who.email, name: who.name || (cl && cl.name) || '' };
        if (fn === 'book') { const f = await FAMILY.findPlayers(ctx.db, stripe, who.email); fam.member = await SCHED.rentFree(ctx.db, (f.players || []).some((p) => String(p.status || 'active') !== 'finished'), cl); }
        /* the list must never fail because the member check did (the sheet then showed no courts at all): it only decides whether a card is offered */
        if (fn === 'list') { try { const f = await FAMILY.findPlayers(ctx.db, stripe, who.email); fam.member = await SCHED.rentFree(ctx.db, (f.players || []).some((p) => String(p.status || 'active') !== 'finished'), cl); } catch (e) { fam.member = true; logger.warn('family court list: member check failed', { by: who.email, error: String(e && e.message).slice(0, 200) }); } }
        const payDeps = Object.assign(schedDeps(ctx.db), {
          checkout: async (o) => { const customer = await S.findOrCreateCustomer(stripe, { email: o.email, name: o.name }); const meta = Object.assign({ kind: 'court-rental', rental: o.id, source: 'proworld-backend' }, o.qb || {});
            const ses = await stripe.checkout.sessions.create({ mode: 'payment', customer: customer.id, payment_method_types: ['card'], line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: o.cents, product_data: { name: o.label.slice(0, 240) } } }],
              payment_intent_data: { description: o.label.slice(0, 900), metadata: meta, setup_future_usage: 'off_session' }, metadata: meta, expires_at: Math.floor(Date.now() / 1000) + Math.max(30, o.minutes) * 60,
              success_url: `${ROSTER.SITE}/family?court=${encodeURIComponent(o.id)}`, cancel_url: `${ROSTER.SITE}/family?courtx=${encodeURIComponent(o.id)}` }, { idempotencyKey: SCHED.rentKey.page(o) });
            return { url: ses.url, id: ses.id }; },
          refund: async (o) => { try { return await stripe.refunds.create({ payment_intent: o.intent, amount: o.cents, reason: 'requested_by_customer', metadata: { kind: 'court-rental', rental: o.id } }, { idempotencyKey: SCHED.rentKey.refund(o) }); } catch (e) { logger.error('family court refund failed', { id: o.id, code: (e && e.code) || '', type: (e && e.type) || '', status: (e && e.statusCode) || 0 }); throw e; } },
          /* the card on file: the customer's main card, or the one they last saved. Charged with the client present, so a bank that wants a check sends them to the payment page instead. */
          card: async (email) => { const found = await stripe.customers.list({ email, limit: 1 }); const c = found.data[0]; if (!c) return null; const def = S.customerId((c.invoice_settings || {}).default_payment_method) || '';
            const pms = (await stripe.paymentMethods.list({ customer: c.id, type: 'card', limit: 10 })).data || []; const now = new Date(); const live = pms.filter((m) => m.card && (m.card.exp_year > now.getFullYear() || (m.card.exp_year === now.getFullYear() && m.card.exp_month >= now.getMonth() + 1)));
            const pm = live.find((m) => m.id === def) || live[0]; if (!pm) return null; const br = String(pm.card.brand || 'card'); return { customer: c.id, pm: pm.id, brand: br === 'amex' ? 'Amex' : br.charAt(0).toUpperCase() + br.slice(1), last4: pm.card.last4 }; },
          charge: async (o) => { const meta = Object.assign({ kind: 'court-rental', rental: o.id, source: 'proworld-backend', paid_with: 'card-on-file' }, o.qb || {}); let pi = null;
            try { pi = await stripe.paymentIntents.create({ amount: o.cents, currency: 'usd', customer: o.card.customer, payment_method: o.card.pm, payment_method_types: ['card'], confirm: true, description: o.label.slice(0, 900), metadata: meta, receipt_email: o.email }, { idempotencyKey: SCHED.rentKey.card(o) }); }
            catch (e) { logger.warn('family court card not charged', { id: o.id, code: (e && e.code) || '', type: (e && e.type) || '', status: (e && e.statusCode) || 0 }); return { ok: false }; }
            if (pi.status === 'succeeded') return { ok: true, intent: pi.id };
            try { await stripe.paymentIntents.cancel(pi.id); } catch (e) { /* it expires on its own */ } return { ok: false }; },
          paid: async (sid) => { const ses = await stripe.checkout.sessions.retrieve(sid); return { paid: ses.payment_status === 'paid', intent: S.customerId(ses.payment_intent) || '' }; } });
        if (fn === 'confirm') { const out = await SCHED.rentConfirm(ctx.db, fam, b, payDeps); logger.info('family court confirm', { by: who.email, id: S.clean(b.id, 80), status: out.status }); return send(res, 200, out); }
        if (fn === 'book') { const out = await SCHED.rentBook(ctx.db, fam, b, payDeps); logger.info('family court book', { by: who.email, id: out.id, paid: !!out.pay, card: !!out.charged }); return send(res, 200, out); }
        const out = fn === 'slots' ? await SCHED.rentSlots(ctx.db, fam, b) : fn === 'list' ? await SCHED.rentList(ctx.db, fam, payDeps) : fn === 'book' ? await SCHED.rentBook(ctx.db, fam, b, schedDeps(ctx.db)) : await SCHED.rentCancel(ctx.db, fam, b, payDeps);
        if (fn === 'book' || fn === 'cancel') logger.info('family court ' + fn, { by: who.email, id: out.id || S.clean(b.id, 80) });
        return send(res, 200, out);
      }
      /* privates from the client's calendar (Nov 19, 2026): the coaches of a kind, a coach's open times on a day, book one, cancel one */
      if (route === 'POST /family/private/slots' || route === 'POST /family/private/courts' || route === 'POST /family/private/book' || route === 'POST /family/private/cancel') {
        const found = await FAMILY.findPlayers(ctx.db, stripe, who.email); const players = (found.players || []).concat(await familyPeople(ctx.db, who.email, found.players));   // the adults on the profile book privates too
        const deps = privateDeps(ctx.db, stripe);
        if (acting) b.late = false;   // viewing as the client: a cancel that charges the card is the family's own tap, never an owner's
        if (route.endsWith('/courts')) return send(res, 200, await COACHCAL.familyCourts(ctx.db, who, b, players));
        const out = route.endsWith('/slots') ? await COACHCAL.familySlots(ctx.db, who, b, players) : route.endsWith('/book') ? await COACHCAL.familyBook(ctx.db, who, b, players, deps) : await COACHCAL.familyCancel(ctx.db, who, b, players, deps);
        if (!route.endsWith('/slots')) logger.info('family private ' + route.slice(21), { by: who.email, id: out.id || S.clean(b.id, 80) });
        /* F-148 (Dec 21, 2026): a day the academy is closed says so, not 'No open time that day' */
        if (route.endsWith('/slots') && out && typeof out === 'object') { try { const dk = COACHCAL.dayKind(S.clean(b.date, 12)); if (dk.closed) out.closed = true; else if (dk.until != null) out.halfUntil = dk.until; } catch (e) { /* the times as they are */ } }
        return send(res, 200, out);
      }
      // notifications on a parent's phone (Nov 19, 2026): the same subscriptions the team has, kept under the parent's e-mail
      if (route === 'GET /family/push/key') return send(res, 200, { key: (await PUSH.keys(ctx.db)).publicKey });
      if (route === 'POST /family/push/subscribe') { const out = await PUSH.subscribe(ctx.db, who, b); logger.info('family push on', { by: who.email }); return send(res, 200, out); }
      if (route === 'POST /family/push/apns') { const out = await PUSH.registerApns(ctx.db, who, b); logger.info('family push on (app)', { by: who.email }); return send(res, 200, out); }
      throw S.err(404, 'route', 'No such family route.');
    }

    if (path.startsWith('/api/marketing/')) {
      // the idea engine, live (Oct 28): owners, administrators and the Marketing people
      const who = await ADMIN.requireMarketing(req);
      const b = req.body || {};
      if (route === 'POST /marketing/ideas') { const out = await IDEAS.ideas(ctx.db, who, b); logger.info('ideas', { by: who.email, coach: b.coach || '', n: out.ideas.length, took: out.took }); return send(res, 200, out); }
      if (route === 'POST /marketing/plan') { const out = await PLAN.assist(ctx.db, who, b); return send(res, 200, out); }
      if (route === 'GET /marketing/ideas/status') { const st = await IDEAS.settings(ctx.db, true); return send(res, 200, { ready: /^sk-ant-/.test(String(st.anthropicKey || '')), by: st.by || '', at: st.at || 0 }); }
      throw S.err(404, 'route', 'No such marketing route.');
    }

    if (path.startsWith('/api/coach/')) {
      // the Coach Portal's own routes (Nov 4): a text to a family through the academy's JustCall line, the conversation, the inbox.
      // Anyone active on the staff list with the portal; a coach reaches only the players whose record carries their name.
      let who = await ADMIN.requireCoach(req); const b = req.body || {};
      const readCoach = S.clean(req.headers['x-read-coach'], 120);
      /* who reads the coaches' chats: the owners' switch per person (Dec 19, 2026) */
      if (route === 'GET /coach/readable') return send(res, 200, await ADMIN.readable(ctx.db, who));
      if (route === 'GET /coach/chatreaders') return send(res, 200, await ADMIN.chatReaderList(ctx.db, who));
      if (route === 'POST /coach/chatreaders/set') { const out = await ADMIN.setChatReader(ctx.db, who, b); logger.info('chat reader switch', { by: who.email, email: out.email, on: out.on }); return send(res, 200, out); }
      if (readCoach && !who.viewing && req.method === 'GET') who = await ADMIN.readAs(who, readCoach);   // a director reading one coach's chats: that coach's view, reading only
      if (who.viewing) {
        // an owner looking at the portal as this person ("View as"): reading only, and nothing is marked as read for them
        if (route === 'GET /coach/thread') return send(res, 200, await COACHTEXT.thread(ctx.db, who, S.clean(req.query.player, 60), { conv: S.clean(req.query.conv, 40), markRead: false }));
        if (route === 'GET /coach/inbox') return send(res, 200, await COACHTEXT.inbox(ctx.db, who));
        if (route === 'GET /coach/groups') return send(res, 200, await COACHTEXT.groups(ctx.db, who));
        if (route === 'GET /coach/push/key') return send(res, 200, { key: (await PUSH.keys(ctx.db)).publicKey });
        if (route === 'POST /coach/calendar') return send(res, 200, await SCHED.week(ctx.db, who, b));
        if (route === 'POST /coach/read') return send(res, 200, { ok: true, viewing: true });
        throw S.err(403, 'viewing', `You are looking at the portal as ${who.firstName || 'this person'}. Go back to your own view to send or change anything.`);
      }
      if (route === 'POST /coach/text') { const out = await COACHTEXT.text(ctx.db, who, b); logger.info('coach text', { by: who.email, player: S.clean(b.player, 60), conv: out.conv, sent: out.sent, failed: out.failed, tick: out.tick }); return send(res, 200, out); }
      if (route === 'GET /coach/thread') return send(res, 200, await COACHTEXT.thread(ctx.db, who, S.clean(req.query.player, 60), { conv: S.clean(req.query.conv, 40), markRead: String(req.query.peek || '') !== '1' }));
      if (route === 'POST /coach/group') { const out = await COACHTEXT.group(ctx.db, who, b); logger.info('coach group text', { by: who.email, gid: out.gid, sent: out.sent, skipped: out.skipped, total: out.total }); return send(res, 200, out); }
      if (route === 'GET /coach/groups') return send(res, 200, await COACHTEXT.groups(ctx.db, who));
      // notifications on the phone (Nov 13): the public key, this phone's subscription, a test to yourself
      if (route === 'GET /coach/push/key') return send(res, 200, { key: (await PUSH.keys(ctx.db)).publicKey });
      if (route === 'POST /coach/push/subscribe') { const out = await PUSH.subscribe(ctx.db, who, b); logger.info('push on', { by: who.email }); return send(res, 200, out); }
      if (route === 'POST /coach/push/unsubscribe') return send(res, 200, await PUSH.unsubscribe(ctx.db, who, b));
      if (route === 'POST /coach/push/apns') { const out = await PUSH.registerApns(ctx.db, who, b); logger.info('push on (app)', { by: who.email }); return send(res, 200, out); }
      if (route === 'POST /coach/push/apns/off') return send(res, 200, await PUSH.unregisterApns(ctx.db, who, b));
      if (route === 'POST /coach/push/test') return send(res, 200, await PUSH.send(ctx.db, [who.email], { title: 'PROWORLD', body: 'Notifications are on for this phone.', url: '/portal', tag: 'test' }));
      // the coach's calendar (Nov 19, 2026): a week of academy hours, privates and open times; time off
      if (route === 'POST /coach/calendar') return send(res, 200, await SCHED.week(ctx.db, who, b));
      if (route === 'POST /coach/private/done') { const out = await COACHCAL.done(ctx.db, who, b, privateDeps(ctx.db, S.stripeFor(key))); logger.info('private done', { by: who.email, id: out.id, bill: out.bill && out.bill.state }); return send(res, 200, out); }
      if (route === 'POST /coach/private/ack') { const out = await COACHCAL.ack(ctx.db, who, b); logger.info('private received', { by: who.email, id: out.id }); return send(res, 200, out); }
      /* the rest of the one schedule (Nov 20, 2026): hours, days off through an owner, privates added by staff, the court plan, rain */
      if (route === 'POST /coach/calendar/hours') { const out = await SCHED.setHours(ctx.db, who, b); logger.info('coach hours', { by: who.email, coach: S.clean(b.coach, 40) }); return send(res, 200, out); }
      if (route === 'POST /coach/timeoff/ask') { const out = await SCHED.askOff(ctx.db, who, b, schedDeps(ctx.db)); logger.info('time off asked', { by: who.email, id: out.id, status: out.status }); return send(res, 200, out); }
      if (route === 'POST /coach/timeoff/decide') { const out = await SCHED.decideOff(ctx.db, who, b, schedDeps(ctx.db)); logger.info('time off decided', { by: who.email, id: S.clean(b.id, 80), status: out.status }); return send(res, 200, out); }
      if (route === 'POST /coach/timeoff/withdraw') return send(res, 200, await SCHED.withdrawOff(ctx.db, who, b));
      if (route === 'POST /coach/private/players') return send(res, 200, await SCHED.coachPlayers(ctx.db, who, b));
      if (route === 'POST /coach/private/slots') return send(res, 200, await SCHED.coachSlots(ctx.db, who, b));
      if (route === 'POST /coach/private/book') { const out = await SCHED.coachBook(ctx.db, who, b, schedDeps(ctx.db)); logger.info('private added by staff', { by: who.email, id: out.id }); return send(res, 200, out); }
      if (route === 'POST /coach/private/cancel') { const out = await SCHED.coachCancel(ctx.db, who, b, schedDeps(ctx.db)); logger.info('private canceled by staff', { by: who.email, id: S.clean(b.id, 80) }); return send(res, 200, out); }
      if (route === 'POST /coach/courts/plan') return send(res, 200, Object.assign(await SCHED.plan(ctx.db, S.clean(b.date, 12)), await SCHED.planState(ctx.db)));
      if (route === 'POST /coach/courts/plan/apply') { const out = await SCHED.applyPlan(ctx.db, who, b); logger.info('court plan applied', { by: who.email, days: out.days }); return send(res, 200, out); }
      if (route === 'POST /coach/courts/plan/clear') { const out = await SCHED.clearPlan(ctx.db, who, b); logger.info('court plan cleared', { by: who.email, date: S.clean(b.date, 12) }); return send(res, 200, out); }
      if (route === 'POST /coach/courts/plan/auto') return send(res, 200, await SCHED.planAuto(ctx.db, who, b));
      // payroll from the schedule (Nov 20, 2026): owners read the period and set the rates; a coach asks for an extra
      if (route === 'POST /coach/payroll') return send(res, 200, await PAYROLL.report(ctx.db, who, b));
      if (route === 'POST /coach/payroll/rates') { const out = await PAYROLL.setRate(ctx.db, who, b); logger.info('payroll rates', { by: who.email, coach: S.clean(b.coach, 40) }); return send(res, 200, out); }
      if (route === 'POST /coach/payroll/extra') { const out = await PAYROLL.addExtra(ctx.db, who, b, schedDeps(ctx.db)); logger.info('payroll extra', { by: who.email, id: out.id, status: out.status }); return send(res, 200, out); }
      if (route === 'POST /coach/payroll/extra/decide') { const out = await PAYROLL.decideExtra(ctx.db, who, b); logger.info('payroll extra decided', { by: who.email, id: S.clean(b.id, 80) }); return send(res, 200, out); }
      // pay profiles (Dec 21, 2026): one per worker, owners only; step 1 of the payroll plan. Nothing is paid from here.
      if (route === 'POST /coach/payroll/profiles') return send(res, 200, await PAYPROFILE.list(ctx.db, who));
      if (route === 'POST /coach/payroll/profile') { const out = await PAYPROFILE.save(ctx.db, who, b); logger.info('pay profile saved', { by: who.email, key: out.profile.key }); return send(res, 200, out); }
      // the payroll engine (Dec 21, 2026; step 2): the period from the pay profiles, mark it paid, the QuickBooks sheet; a coach marks a private taught or rained out
      if (route === 'POST /coach/payroll/period') return send(res, 200, await PAYROLL2.period(ctx.db, who, b));
      if (route === 'POST /coach/payroll/period/csv') { const d = await PAYROLL2.period(ctx.db, who, b); return send(res, 200, { csv: PAYROLL2.csv(d), name: `payroll-${d.from}-to-${d.to}.csv` }); }
      if (route === 'POST /coach/payroll/lock') { const out = await PAYROLL2.lock(ctx.db, who, b); logger.info('pay period locked', { by: who.email, from: out.from, to: out.to, toPay: out.totals.toPay }); return send(res, 200, out); }
      if (route === 'POST /coach/payroll/legacy') { const out = await PAYROLL2.legacy(ctx.db, who, b); logger.info('legacy rate mark', { by: who.email, player: S.clean(b.player, 80), on: out.on }); return send(res, 200, out); }
      if (route === 'POST /coach/private/checkin') { const out = await PAYROLL2.checkin(ctx.db, who, b); logger.info('private check-in', { by: who.email, date: S.clean(b.date, 12), mark: out.mark }); return send(res, 200, out); }
      if (route === 'POST /coach/payroll/mine') return send(res, 200, await PAYROLL.myExtras(ctx.db, who));
      /* the rain call on one session (brief 2D): any staff member lists today's sessions; the call gives the credits and tells the families */
      /* the coach's roster on the phone (Plan R-014, Dec 17, 2026): the day's sessions, and one tap Present / Late / Absent */
      if (route === 'POST /coach/roster') return send(res, 200, await ATTEND.roster(ctx.db, who, b));
      /* R-015 walk-in: find a player, add them to today's session with a billing choice, take them off again. Nothing is charged. */
      /* R-027 coach change history: the line is written right after a move; a reason; the recent list; the owner's switch for telling families */
      if (route === 'POST /coach/coachchange/log') { const out = await require('./lib/coachchange').log(ctx.db, who, b); if (out.id) logger.info('coach change', { by: who.email, player: b.player, from: out.from, to: out.to }); return send(res, 200, out); }
      if (route === 'POST /coach/coachchange/reason') return send(res, 200, await require('./lib/coachchange').reason(ctx.db, who, b));
      if (route === 'POST /coach/coachchange/recent') return send(res, 200, await require('./lib/coachchange').recent(ctx.db, who, b));
      if (route === 'POST /coach/coachchange/notify') { const out = await require('./lib/coachchange').setNotify(ctx.db, who, b); logger.info('coach change notices switch', { by: who.email, on: out.on }); return send(res, 200, out); }
      /* R-028 My players: the caller's own players with plan, days, sessions left and the parent to call. No money fields. */
      if (route === 'POST /coach/makeup/requests') return send(res, 200, await require('./lib/makeupreq').list(ctx.db, who));
      if (route === 'POST /coach/makeup/decide') { const out = await require('./lib/makeupreq').decide(ctx.db, who, b, mkrDeps(ctx.db));
        /* a yes books the day on the child's schedule (the family side's step, Dec 20, 2026): the same checks as a family booking, only the 6 PM line is lifted.
           If the day cannot be booked (no make-up left, the session full), the request stays approved and open, and the desk settles it by hand. */
        if (out.approved) { try { const rq = await ctx.db.doc('familyRequests/' + S.clean(b.id, 80)).get(); const r = rq.exists ? (rq.data() || {}) : {}; const day = r.date || r.when; const ps = r.player ? await ctx.db.doc('players/' + S.clean(r.player, 80)).get() : null;
          if (ps && ps.exists && /^\d{4}-\d\d-\d\d$/.test(String(day))) { const pl = Object.assign({ id: ps.id }, ps.data() || {}); await FAMILY.days(ctx.db, { email: r.email, name: r.name || '' }, { player: pl.id, action: 'makeup', date: day }, [pl], { approved: true }); await rq.ref.set({ state: 'done', booked: true, bookedAt: Date.now() }, { merge: true }); out.booked = true; }
        } catch (e) { out.booked = false; out.bookWhy = String((e && e.message) || '').slice(0, 200); logger.warn('approved make-up not booked', { id: S.clean(b.id, 80), message: out.bookWhy }); } } logger.info('make-up request answered', { by: who.email, id: S.clean(b.id, 80), approved: out.approved, as: out.by }); return send(res, 200, out); }
      if (route === 'POST /coach/myplayers') return send(res, 200, await require('./lib/myplayers').list(ctx.db, who));
      /* R-040: the weekly note from the assigned coach (worked on / a win / next). The family is told only once the owners switch that on. */
      /* R-041: the monthly quick follow-up per child, logged by the coach in one line */
      if (route === 'POST /coach/followups') return send(res, 200, await require('./lib/followup').mine(ctx.db, who));
      if (route === 'POST /coach/followups/save') return send(res, 200, await require('./lib/followup').save(ctx.db, who, b));
      if (route === 'POST /coach/weeknotes') return send(res, 200, await require('./lib/weeknote').mine(ctx.db, who));
      /* Owner, Dec 18, 2026 (Parents chat, with a word to Coaches and Admin in the Changelog): a weekly note NEVER e-mails the family. It is kept behind the
         bell in the app, and the phone is buzzed only for a family that left "Coach notes" on in its notification settings. */
      if (route === 'POST /coach/weeknotes/save') { const tf = async (email, m) => { try { await NOTICES.personal(ctx.db, email, m.push); } catch (e) { /* Home still shows the note */ } let want = true; try { const fp = await ctx.db.doc('familyPrefs/' + String(email).toLowerCase()).get(); want = NOTICES.prefsOf(fp.exists ? fp.data() : {}).notes; } catch (e) { want = true; } if (want) { try { await PUSH.send(ctx.db, [email], m.push); } catch (e) { /* no phone on */ } } };
        const out = await require('./lib/weeknote').save(ctx.db, who, b, CAL.todayET(), { tellFamily: (email, m) => tf(email, { push: { title: m.title, body: NOTICES.pushBody(m.text), url: '/family', tag: 'weeknote' } }) }); logger.info('weekly note', { by: who.email, player: out.note.player, week: out.week, told: out.told }); return send(res, 200, out); }
      /* R-042: the end-of-semester report card, written by the coach here; Admin releases it to the parent (POST /admin/reportcard/release) */
      /* THE REPORT CARD IS OFF (owner, Dec 18, 2026, 9:53 PM: "we don't need these. Delete the report card."; 10:00 PM: "Yes, do it.").
         The four routes answer "off": the coach portal then draws no report card line, no card can be written, and nothing can be released
         to a family. Done here by the Parents chat at the owner's order. The screens, lib/reportcard.js and its routes were taken out by
         Coaches and Admin on Dec 20, 2026; the three answers below stay for a phone that still runs an older page. */
      if (route === 'POST /coach/reportcards') return send(res, 200, { off: true });
      if (route === 'POST /coach/reportcards/save' || route === 'POST /admin/reportcard/release') return send(res, 410, { error: 'off', message: 'The report card was dropped. Nothing was saved or sent.' });
      if (route === 'GET /admin/reportcards') return send(res, 410, { error: 'off', message: 'The report card was dropped.' });
      /* R-045: what the coach said, sorted into the three lines; a draft only, nothing is saved or sent */
      if (route === 'POST /coach/weeknotes/draft') { try { return send(res, 200, await ASSISTANT.noteDraft(ctx.db, b.said, b.kid)); } catch (e) { if (e && e.detail) e.message = `${e.message} [${e.detail}]`; throw e; } }
      if (route === 'POST /coach/weeknotes/overview') { if (!(who.owner || who.admin || who.director)) throw S.err(403, 'director', 'Directors and owners only.'); return send(res, 200, await require('./lib/weeknote').overview(ctx.db, CAL.todayET())); }
      if (route === 'POST /coach/weeknotes/notify') { const out = await require('./lib/weeknote').setNotify(ctx.db, who, b); logger.info('weekly notes to families switch', { by: who.email, on: out.on }); return send(res, 200, out); }
      if (route === 'POST /coach/roster/search') return send(res, 200, await ATTEND.search(ctx.db, who, b));
      if (route === 'POST /coach/roster/walkin') { const out = await ATTEND.walkin(ctx.db, who, b, { tellDesk: (text) => NOTIFY.slack(ctx.db, 'desk', '*Try-out*', [text]) });
        /* a day swap (owners, Dec 20, 2026): no charge, and the family gets a notice that shows the drop-in price */
        if (out.billing === 'swap') { try { const wd = walkDeps(ctx.db, S.stripeFor(key)); const c = await wd.contact({ pid: out.player }); const d = WALKPAY.dropinOf(c.program, out.session); const short = String(out.name || '').split(' ')[0] || 'Your player';
          const said = `${short} trained today in ${out.session} ${out.from}, a day that is not on the plan. We swapped the day, no charge (swap ${out.swapNo} of ${ATTEND.SWAPS_A_MONTH} this month). After ${ATTEND.SWAPS_A_MONTH} swaps in a month an extra day is a drop-in${d ? ', $' + d.price : ''}.`;
          if (c.email) { await wd.tell(String(c.email).trim().toLowerCase(), { title: 'Day swapped, no charge', body: said, url: '/family', tag: 'swap' }); out.told = true; } } catch (e) { logger.warn('swap notice not sent', { message: e && e.message }); } }
        if (out.billing === 'dropin') { try { const pl = await WALKPAY.prepare(ctx.db, out.id, walkDeps(ctx.db, S.stripeFor(key))); out.pay = { card: pl.card, cardWords: pl.cardWords, sent: pl.sent, amount: pl.amount }; } catch (e) { logger.warn('walk-in link not made', { message: e && e.message }); } } logger.info('roster walk-in', { by: who.email, player: out.player, billing: out.billing }); return send(res, 200, out); }
      if (route === 'POST /coach/roster/walkout') { const out = await ATTEND.walkout(ctx.db, who, b); logger.info('roster walk-in removed', { by: who.email, id: out.id }); return send(res, 200, out); }
      // the coach's court sheet (F-167, Dec 22, 2026): courts, coaches and names of a class; copy last week; post
      if (route === 'POST /coach/sheet') return send(res, 200, await COURTSHEET.get(ctx.db, who, b));
      if (route === 'POST /coach/sheet/save') return send(res, 200, await COURTSHEET.save(ctx.db, who, b));
      if (route === 'POST /coach/sheet/copy') { const out = await COURTSHEET.copy(ctx.db, who, b); logger.info('court sheet copied', { by: who.email, from: out.from, kept: out.kept }); return send(res, 200, out); }
      if (route === 'POST /coach/sheet/post') { const out = await COURTSHEET.post(ctx.db, who, b); logger.info('court sheet posted', { by: who.email, coaches: out.coaches.length, placed: out.placed }); return send(res, 200, out); }
      if (route === 'POST /coach/sheet/utr') return send(res, 200, await COURTSHEET.utr(ctx.db, who, b));
      // the week board on its own page, /week (test, Jan 1, 2027): for the coaches; writes only weekBoards/*
      if (route === 'POST /coach/week') return send(res, 200, await WEEKBOARD.get(ctx.db, who, b));
      if (route === 'POST /coach/week/rev') return send(res, 200, await WEEKBOARD.rev(ctx.db, who, b));
      if (route === 'POST /coach/week/live') return send(res, 200, await WEEKBOARD.live(ctx.db, who, b));
      if (route === 'POST /coach/week/ask') return send(res, 200, await WEEKOLIVIA.ask(ctx.db, who, b));
      if (route === 'POST /coach/week/save') return send(res, 200, await WEEKBOARD.save(ctx.db, who, b));
      if (route === 'POST /coach/roster/mark') { const out = await ATTEND.mark(ctx.db, who, b); logger.info('roster mark', { by: who.email, player: out.player, mark: out.mark || 'cleared' }); return send(res, 200, out); }
      if (route === 'POST /coach/rain/sessions') { const r = await SCHED.rainSessions(ctx.db, S.clean(b.date, 12)); return send(res, 200, { date: r.date, sessions: r.sessions, outcomes: SCHED.RAIN_OUT }); }
      if (route === 'POST /coach/rain/call') { const out = await SCHED.rainCall(ctx.db, who, b, schedDeps(ctx.db)); logger.info('rain call', { by: who.email, key: S.clean(b.key, 80), outcome: out.outcome, credits: out.credits, told: out.told }); return send(res, 200, out); }
      if (route === 'POST /coach/rain') { const out = await SCHED.rain(ctx.db, who, b, schedDeps(ctx.db)); if (b.send) logger.info('rain notice', { by: who.email, send: b.send, sent: out.sent, total: out.total }); return send(res, 200, out); }
      if (route === 'POST /coach/calendar/off') { const out = await SCHED.setOff(ctx.db, who, b); logger.info('coach calendar off', { by: who.email, date: S.clean(b.date, 12), remove: !!b.remove }); return send(res, 200, out); }
      if (route === 'GET /coach/inbox') return send(res, 200, await COACHTEXT.inbox(ctx.db, who));
      if (route === 'POST /coach/read') return send(res, 200, await COACHTEXT.markRead(ctx.db, who, b));   // "I read this chat" (Nov 4 evening: one chat per number, group chats)
      throw S.err(404, 'route', 'No such coach route.');
    }

    if (route.startsWith('POST /voice/twiml/')) {
      // Twilio asks what to do with a call (Nov 17): the secret is in the address, as with the team hook; the answer is TwiML, not JSON
      const out = await VOICE.twiml(ctx.db, route.slice('POST /voice/twiml/'.length), req.body || {}, { ring: (email, label) => PUSH.send(ctx.db, [email], { title: 'Call: ' + String(label).slice(0, 60), body: 'A family is calling your ProWorld line. Open the app to answer.', url: '/portal', tag: 'call' }) });
      logger.info('voice call', { from: String((req.body || {}).From || '').startsWith('client:') ? 'app' : 'outside' });
      res.status(200).set('Cache-Control', 'no-store').set('Content-Type', 'text/xml; charset=utf-8').send(out); return;
    }
    if (route.startsWith('POST /voice/done/')) {
      // Twilio says how a call ended (Dec 21, 2026): the same secret address; kept in callLog, an answered call ticks the week's contact
      const out = await VOICE.done(ctx.db, route.slice('POST /voice/done/'.length), req.query || {}, req.body || {}, { missed: async (email, text) => { try { await TEAM.direct(ctx.db, email, text); } catch (e) { /* the log has it */ } } });
      logger.info('voice call ended', { dir: String((req.query || {}).d || ''), status: String((req.body || {}).DialCallStatus || '') });
      res.status(200).set('Cache-Control', 'no-store').set('Content-Type', 'text/xml; charset=utf-8').send(out); return;
    }
    if (route === 'GET /voice/calls') { const who = await ADMIN.requireTeam(req); return send(res, 200, await VOICE.recent(ctx.db, who)); }
    if (route === 'GET /voice/token') { const who = await ADMIN.requireTeam(req); return send(res, 200, await VOICE.token(ctx.db, who)); }
    if (route.startsWith('POST /team/hook/')) {
      // the same door with the secret in the address, the way Slack's own "incoming webhook" works: a system that can only be given a
      // webhook address (the concierge's SLACK_WEBHOOK) is pointed here and its lines land in Team. settings/teamHook { key }, made by an owner.
      const given = route.slice('POST /team/hook/'.length); const snap = await ctx.db.doc('settings/teamHook').get(); const key = snap.exists ? String((snap.data() || {}).key || '') : '';
      if (key.length < 32 || !FEED.sameKey(given, key)) throw S.err(401, 'key', 'That address is not right.');
      const out = await TEAM.hook(ctx.db, Object.assign({}, req.body || {}, { channel: String(req.query && req.query.channel || (req.body || {}).channel || '') })); logger.info('team hook (address)', { ok: out.ok }); return send(res, 200, out);
    }
    if (route === 'POST /team/hook') {
      // another system of ours speaking to the team (the concierge): the roster feed key it already holds, in the X-Roster-Key header
      await FEED.requireKey(ctx.db, req); const out = await TEAM.hook(ctx.db, req.body || {}); logger.info('team hook', { channel: S.clean((req.body || {}).channel, 40), ok: out.ok }); return send(res, 200, out);
    }
    if (path.startsWith('/api/team/')) {
      // the team's own messaging (Nov 15): the names of the team, the notification after a message, and this phone's notifications for people
      // who hold no Coach Portal (the same engine as /api/coach/push/*). Anyone active on the staff list.
      const who = await ADMIN.requireTeam(req); const b = req.body || {};
      if (route === 'GET /team/people') return send(res, 200, await TEAM.people(ctx.db));
      // try-outs (Dec 22, 2026; lib/tryouts.js): every tick, the waiver, the coach's three lines, no-show or rain, the practical information per program
      if (route === 'POST /team/onboarding') { const out = await require('./lib/onboarding').act(ctx.db, who, b, {}); if (!['list', 'waiver-open'].includes(b.do)) logger.info('onboarding', { by: who.email, do: String(b.do || ''), step: String(b.step || '') }); return send(res, 200, out); }   // a new family's checklist (lib/onboarding.js)
      if (route === 'POST /team/tryout') { const out = await require('./lib/tryouts').act(ctx.db, who, b, { tell: (e, text) => TEAM.direct(ctx.db, e, text) }); if (!['info', 'waiver-open'].includes(b.do)) logger.info('tryout', { by: who.email, do: String(b.do || ''), step: String(b.step || b.status || '') }); return send(res, 200, out); }
      // timesheets and My Pay (Dec 22, 2026; payroll step 3): anyone on the team logs their own shifts; a director or an owner approves; a person reads their own pay
      if (route === 'POST /team/timesheet') return send(res, 200, await TIMESHEET.view(ctx.db, who, b));
      if (route === 'POST /team/timesheet/save') { const out = await TIMESHEET.save(ctx.db, who, b); logger.info('shift logged', { by: who.email, key: out.shift.key, date: out.shift.date, carry: out.carry }); return send(res, 200, out); }
      if (route === 'POST /team/timesheet/confirm') { const out = await TIMESHEET.confirm(ctx.db, who, b); logger.info('shifts confirmed', { by: who.email, saved: out.saved }); return send(res, 200, out); }
      if (route === 'POST /team/timesheet/remove') return send(res, 200, await TIMESHEET.remove(ctx.db, who, b));
      if (route === 'POST /team/timesheet/queue') return send(res, 200, await TIMESHEET.queue(ctx.db, who));
      if (route === 'POST /team/timesheet/decide') { const out = await TIMESHEET.decide(ctx.db, who, b); logger.info('shift decided', { by: who.email, status: out.status }); return send(res, 200, out); }
      if (route === 'POST /team/pay') return send(res, 200, await TIMESHEET.myPay(ctx.db, who, b));
      if (route === 'POST /team/here') return send(res, 200, await TEAM.here(ctx.db, who, b));
      if (route === 'POST /team/profile') return send(res, 200, await TEAM.setProfile(ctx.db, who, b));
      if (route === 'GET /team/ice') return send(res, 200, await TEAM.ice(ctx.db));
      if (route === 'POST /team/ring') { const out = await TEAM.ring(ctx.db, who, b); logger.info('team call', { by: who.email, to: out.to || 0, sent: out.sent || 0 }); return send(res, 200, out); }
      if (route === 'POST /team/ring/end') return send(res, 200, await TEAM.ringEnd(ctx.db, who, b));
      if (route === 'POST /team/push/state') return send(res, 200, await PUSH.setState(ctx.db, who, b));
      if (route === 'POST /team/notify') { const out = await TEAM.notify(ctx.db, who, b); logger.info('team message', { by: who.email, chat: S.clean(b.chat, 80), to: out.to || 0, sent: out.sent || 0 }); return send(res, 200, out); }
      if (route === 'GET /team/push/key') return send(res, 200, { key: (await PUSH.keys(ctx.db)).publicKey });
      if (route === 'POST /team/push/subscribe') return send(res, 200, await PUSH.subscribe(ctx.db, who, b));
      if (route === 'POST /team/push/unsubscribe') return send(res, 200, await PUSH.unsubscribe(ctx.db, who, b));
      if (route === 'POST /team/push/apns') return send(res, 200, await PUSH.registerApns(ctx.db, who, b));
      if (route === 'POST /team/push/apns/off') return send(res, 200, await PUSH.unregisterApns(ctx.db, who, b));
      throw S.err(404, 'route', 'No such team route.');
    }

    if (path.startsWith('/api/admin/')) {
      const who = await ADMIN.requireStaff(req);
      const stripe = S.stripeFor(key); const b = req.body || {};
      if (req.method === 'POST') res.__audit = (out) => AUDIT.write(ctx.db, who, route, b, out);
      /* R-029 the daily exceptions screen (read only; the money rows come from the billing data the page already holds) */
      /* row 332: one walk-in's payment line for Admin (card on file or not, the link, sent or not); `again` sends the link once more */
      /* A drop-in posted on the Admin attendance list gets the same walk-in record as one added on a coach's phone (rows 357, 358):
         the parent's heads-up, the payment link when no card is on file, the 8 PM charge. Kept only for a family billed in the app;
         for anyone else the record is taken away again and the drop-in stays on To charge, billed by hand, as before. */
      if (route === 'POST /admin/attendance/walkin') {
        const w = await ATTEND.deskWalkin(ctx.db, who, b); let pay = null;
        try { pay = await WALKPAY.prepare(ctx.db, w.id, walkDeps(ctx.db, stripe)); } catch (e) { logger.warn('desk walk-in payment line', { id: w.id, message: String((e && e.message) || e).slice(0, 200) }); }
        let kept = false; let why = ''; try { const now = await ctx.db.doc('coachWalkins/' + w.id).get(); const d = now.exists ? (now.data() || {}) : {}; kept = d.inApp === true && !!(d.pay && d.pay.amount != null); why = ATTEND.deskWhy(d, kept, !pay); } catch (e) { kept = false; why = ATTEND.deskWhy(null, false, true); }   // inApp is written on the record by lib/walkpay.js: true only for a family the owners switched to Billed in app
        if (!kept) await ATTEND.deskWalkout(ctx.db, who, { id: w.id });
        logger.info('desk walk-in', { by: who.email, id: w.id, kept, why, card: pay ? pay.card : '', sent: pay ? pay.sent : [] });
        return send(res, 200, { ok: true, id: w.id, kept, why, name: w.name, card: pay ? pay.card : 'unknown', cardWords: pay ? pay.cardWords : '', sent: pay ? pay.sent : [], amount: pay ? pay.amount : null, due: pay ? pay.due : null });
      }
      if (route === 'GET /admin/player/walkins') { if (!(who.owner || who.admin || who.director || who.role === 'desk')) throw S.err(403, 'admin', 'Admin only.'); return send(res, 200, await ATTEND.playerWalkins(ctx.db, req.query && req.query.player)); }
      if (route === 'POST /admin/attendance/walkin/undo') return send(res, 200, await ATTEND.deskWalkout(ctx.db, who, b));
      if (route === 'POST /admin/walkin/pay') { if (!(who.owner || who.admin || who.director || who.role === 'desk')) throw S.err(403, 'admin', 'Admin only.'); const out = await WALKPAY.look(ctx.db, S.clean(b.id, 200), walkDeps(ctx.db, stripe), { again: b.again === true }); logger.info('walk-in payment line', { by: who.email, id: out.id, card: out.card, again: b.again === true, sent: out.sent }); return send(res, 200, out); }
      /* the evening walk-in charge, run now by an owner or an administrator (the same run as 8 PM; a walk-in is never charged twice) */
      if (route === 'POST /admin/walkin/autocharge') { if (!(who.owner || who.admin)) throw S.err(403, 'admin', 'Owners and administrators only.'); const out = await WALKPAY.chargeDue(ctx.db, walkDeps(ctx.db, stripe), CAL.todayET()); logger.info('walk-in charges run by hand', { by: who.email, charged: out.charged, failed: out.failed, cents: out.cents }); return send(res, 200, out); }
      if (route === 'GET /admin/coachwork') { if (!(who.owner || who.admin || who.director || who.role === 'desk')) throw S.err(403, 'admin', 'Admin only.'); return send(res, 200, await require('./lib/coachwork').view(ctx.db, CAL.todayET())); }
      if (route === 'GET /admin/weeknotes') { if (!(who.owner || who.admin || who.director || who.role === 'desk')) throw S.err(403, 'admin', 'Admin only.'); return send(res, 200, await require('./lib/weeknote').overview(ctx.db, CAL.todayET(), S.clean(req.query.week, 12))); }
      if (route === 'GET /admin/exceptions') return send(res, 200, await require('./lib/exceptions').day(ctx.db, S.clean(req.query.date, 12)));
      /* R-012 free / guest / tryout: asked by the desk, approved by an owner, never billed for attendance */
      if (route === 'POST /admin/player/days') { const out = await require('./lib/program').setDays(ctx.db, who, b); try { FEED.forget(); FAMILY.forgetParents(); } catch (e) { /* read again soon */ } return send(res, 200, out); }   // F-124: the days go on the enrollment, so every screen reads them
      if (route === 'POST /admin/comp/set') return send(res, 200, await require('./lib/comp').set(ctx.db, who, b));
      if (route === 'POST /admin/comp/decide') return send(res, 200, await require('./lib/comp').decide(ctx.db, who, b));
      if (route === 'POST /admin/comp/clear') return send(res, 200, await require('./lib/comp').clear(ctx.db, who, b));
      if (route === 'GET /admin/comp') return send(res, 200, await require('./lib/comp').list(ctx.db));
      /* R-013, the register of named discounts: a record; a charge changes only through /apply below (owners). The front desk,
         administrators, Billing and owners read it and write a line down; only an owner approves, declines or ends one. */
      /* Promo codes the owners make (row 332). A record and a check only: the enrollment checkout is what takes the amount off. */
      if (route === 'GET /admin/promos' || route === 'POST /admin/promos/add' || route === 'POST /admin/promos/end') {
        const PROMO = require('./lib/promo');
        if (!PROMO.canRead(who)) throw S.err(403, 'desk', 'That list is for the front desk and the owners.');
        if (route === 'GET /admin/promos') return send(res, 200, await PROMO.list(ctx.db, CAL.todayET()));
        if (route === 'POST /admin/promos/add') return send(res, 200, await PROMO.add(ctx.db, who, b, CAL.todayET()));
        return send(res, 200, await PROMO.end(ctx.db, who, b, CAL.todayET()));
      }
      if (route === 'GET /admin/discounts' || route === 'POST /admin/discounts/add' || route === 'POST /admin/discounts/decide' || route === 'POST /admin/discounts/end' || route === 'POST /admin/discounts/apply') {
        if (!(who.owner || who.admin || who.billing || who.role === 'desk')) throw S.err(403, 'desk', 'That list is for the front desk and the owners.');
        const DISC = require('./lib/discounts');
        /* R-013 step 3: the only place a named discount changes a charge. An owner puts an approved line on the player's plan;
           ending a line that is on a plan takes it off first; a line on a plan is ended, not declined. */
        const DPLAN = require('./lib/discountplan');
        if (route === 'POST /admin/discounts/apply') return send(res, 200, await DPLAN.apply(ctx.db, stripe, who, b, CAL.todayET()));
        if (route === 'POST /admin/discounts/decide') await DPLAN.guardDecline(ctx.db, b);
        if (route === 'POST /admin/discounts/end') { const off = await DPLAN.takeOff(ctx.db, stripe, who, b); const out = await DISC.end(ctx.db, who, b); return send(res, 200, Object.assign(out, { offThePlan: off.taken })); }
        if (route === 'GET /admin/discounts') return send(res, 200, await DISC.list(ctx.db, CAL.todayET(), req.query && req.query.player));
        if (route === 'POST /admin/discounts/add') return send(res, 200, await DISC.add(ctx.db, who, b, CAL.todayET()));
        if (route === 'POST /admin/discounts/decide') return send(res, 200, await DISC.decide(ctx.db, who, b));
        return send(res, 200, await DISC.end(ctx.db, who, b));
      }
      /* R-030 the activity log: anyone who holds the Admin page reads it; the page adds its own few actions */
      if (route === 'GET /admin/activity') return send(res, 200, await AUDIT.list(ctx.db, who, req.query));
      if (route === 'POST /admin/activity/note') return send(res, 200, await AUDIT.note(ctx.db, who, b));
      // Every family's plan, balance and contact is for the owners, administrators, the front desk and whoever holds Billing (Nov 13). A coach or a
      // director holds the backend page for Attendance and Privates: they get an empty answer here, and a refusal on the lists below.
      const seesBilling = !!(who.owner || who.admin || who.billing || who.role === 'desk');
      // the mailbox the sign-in codes go out from: is it set, and a test to the owner's own address (settings/mail is typed on the Dashboard)
      if (route === 'GET /admin/voice') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await VOICE.status(ctx.db)); }
      /* The move from Play by Point (Nov 17, 2026): owners only. preview writes nothing; apply writes players and their contact
         cards, never Stripe. */
      if (route === 'POST /admin/pbp/preview' || route === 'POST /admin/pbp/apply') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.');
        const PBP = require('./lib/pbpimport'); const rows = Array.isArray(b.rows) ? b.rows : [];
        if (!rows.length) throw S.err(400, 'rows', 'There is nothing to read.');
        if (route.endsWith('preview')) return send(res, 200, await PBP.preview(ctx.db, rows));
        const out = await PBP.apply(ctx.db, rows, who); logger.info('play by point import', Object.assign({ by: who.email }, out)); return send(res, 200, out); }
      if (route === 'POST /admin/voice/setup') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const out = await VOICE.setup(ctx.db); logger.info('voice connected', { by: who.email }); return send(res, 200, out); }
      if (route === 'POST /admin/voice/assign') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const out = await VOICE.assign(ctx.db, b); logger.info('voice number', { by: who.email }); return send(res, 200, out); }
      if (route === 'GET /admin/turn') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await TEAM.turnReady(ctx.db)); }
      if (route === 'GET /admin/brain/review') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await BRAIN.review(ctx.db)); }
      if (route === 'GET /admin/dictate' || route === 'POST /admin/dictate') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, route === 'GET /admin/dictate' ? { ready: await DICTATE.ready(ctx.db) } : await DICTATE.saveKey(ctx.db, who, b)); }
      if (route === 'GET /admin/brain' || route === 'POST /admin/brain') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); if (route === 'POST /admin/brain' && b.action === 'clean') { try { return send(res, 200, await ASSISTANT.cleanAnswer(ctx.db, b.q, b.a)); } catch (e) { if (e && e.detail) e.message = `${e.message} [${e.detail}]`; throw e; } } if (route === 'POST /admin/brain' && b.action === 'draft') { try { return send(res, 200, await ASSISTANT.draftAnswer(ctx.db, b.q)); } catch (e) { if (e && e.detail) e.message = `${e.message} [${e.detail}]`; throw e; } } return send(res, 200, route === 'GET /admin/brain' ? await BRAIN.view(ctx.db) : await BRAIN.admin(ctx.db, who, b)); }
      if (route === 'GET /admin/push/who') { if (!who.owner && !who.admin) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await PUSH.who(ctx.db, (await TEAM.people(ctx.db)).people)); }
      if (route === 'GET /admin/apns') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, { ready: await PUSH.apnsReady(ctx.db) }); }
      if (route === 'GET /admin/mail') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, { ready: await MAIL.ready(ctx.db) }); }
      if (route === 'POST /admin/mail/test') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); await MAIL.send(ctx.db, Object.assign({ to: who.email }, SIGNIN.letter('123456'), { subject: 'ProWorld: the sign-in e-mail works' })); return send(res, 200, { sent: true, to: who.email }); }
      if (route === 'GET /admin/overview') { if (!seesBilling) return send(res, 200, { mode: mode(key), who: who.email, billing: false, owner: false, at: new Date().toISOString(), today: CAL.todayET(), pending: [], counts: {}, subscriptions: [], openInvoices: [] }); return send(res, 200, Object.assign({ mode: mode(key), who: who.email, billing: who.billing, owner: who.owner }, await ADMIN.overview(stripe))); }
      if (!seesBilling && ['GET /admin/notices', 'GET /admin/break-notices', 'GET /admin/switch', 'POST /admin/switch/update', 'GET /admin/catalog'].includes(route)) throw S.err(403, 'desk', 'That list is for the front desk and the owners.');
      /* F-176 (Dec 23, 2026): this list answered at 'GET /admin/notices', the same address as the parents' notifications further down, and
         being first it always won: Parent news got this answer and stopped with "Cannot read properties of undefined (reading 'some')".
         No screen reads this list, so it moved to its own address. One address, one answer (test: routes.test.js). */
      if (route === 'GET /admin/break-notices') {
        const ov = await ADMIN.overview(stripe); const out = [];
        // a plan on its own cycle (the staff test) has no break months, so it is skipped here
        for (const s of ov.subscriptions) { if (!s.next || !s.next.date || !['active', 'trialing', 'past_due'].includes(s.status) || s.test) continue; const p = CAL.parts(s.next.date); const text = JOBS.breakMonthNotice(s.program, (s.monthly || 0) * 100, p.y, p.m); if (text) out.push({ subscription: s.id, player: s.player, customer: s.customer, month: s.next.date.slice(0, 7), text }); }
        return send(res, 200, { today: ov.today, notices: out });
      }
      if (route === 'POST /admin/announce') {
        // a line from the backend page to the team's Slack (attendance posted, a court released, a player added at the front desk)
        const which = b.which === 'coaches' ? 'coaches' : 'desk';
        const lines = Array.isArray(b.lines) ? b.lines.slice(0, 8).map((l) => String(l == null ? '' : l).replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, 1500)).filter(Boolean) : null;   // newlines stay (the attendance list)
        const isAttendance = which === 'coaches' && /^\*?(Attendance|[A-Z]{3} \d{1,2} \|)/.test(String(b.text || ''));   // the attendance of a session goes to #full-time-attendance in Team (Nov 15)
        return send(res, 200, { ok: await NOTIFY.slack(ctx.db, which, S.clean(b.text, 600) + ' — ' + (who.name || who.email), lines, isAttendance ? { team: 'attendance' } : null) });
      }
      if (route === 'POST /admin/text') {
        // a text to a family from the backend page (a private booked, a court reserved, a pack running low) — only when texts are switched on.
        // Oct 24 audit: needs the texting permission, the number must belong to a family that opted in, and every send is logged.
        SMS.requireTexting(who);
        const phone = SMS.e164(S.clean(b.phone, 30)); if (!phone) return send(res, 400, { error: 'phone', message: 'That is not a usable mobile number.' });
        const fam = (await SMS.recipients(ctx.db)).find((r) => r.phone === phone);
        if (!fam) return send(res, 403, { error: 'unknown', message: 'That number is not on a family record, so the engine will not text it.' });
        if (!fam.optIn) return send(res, 403, { error: 'optin', message: `${fam.name || 'This family'} has not opted in to texts.` });
        const ok = await NOTIFY.text(ctx.db, phone, S.clean(b.body, 600));
        try { await ctx.db.collection('smsLog').doc().set({ at: Date.now(), sentAt: ok ? Date.now() : null, by: who.email, byName: who.name || '', player: fam.id, playerName: fam.name || '', group: fam.group || '', coach: fam.coach || '', phone, body: S.clean(b.body, 600), status: ok ? 'sent' : 'failed', reason: ok ? '' : 'justcall', batch: 'direct' }); } catch (e) { /* the text went; the log line is best effort */ }
        return send(res, 200, { ok });
      }
      // sign-in accounts for the team (Nov 4, e-mail + password): owners set them up from People & access
      if (route === 'POST /admin/users/status') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, { users: await USERS.status(Array.isArray(b.emails) ? b.emails : []) }); }
      if (route === 'POST /admin/users/ensure') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const out = await USERS.ensure(b.email, b.name); logger.info('sign-in account', { by: who.email, email: out.user.email, created: out.created }); return send(res, 200, out); }
      if (route === 'POST /admin/users/reset') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const out = await USERS.resetLink(b.email, b.name); logger.info('sign-in reset link', { by: who.email, email: out.user.email, created: out.created }); return send(res, 200, out); }
      if (route === 'POST /admin/users/password') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const out = await USERS.setPassword(b.email, b.password, b.name); logger.info('sign-in password set', { by: who.email, email: out.user.email, created: out.created }); return send(res, 200, out); }
      if (route === 'GET /admin/coachalerts') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const st = await NOTIFY.settings(ctx.db, true); const staff = (await ctx.db.collection('staff').where('active', '==', true).get()).docs.map((d) => ({ email: d.id, name: d.data().name || d.id, slack: d.data().slackName || '', linked: !!d.data().slackId, phone: !!d.data().phone })); return send(res, 200, { hasToken: !!st.slackBotToken, staff }); }
      if (route === 'POST /admin/coachalerts') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const tok = S.clean(b.slackBotToken, 200); if (!/^xox[bp]-[A-Za-z0-9-]{20,}$/.test(tok)) throw S.err(400, 'token', 'That does not look like a Slack bot token (it starts with xoxb-).'); await ctx.db.doc('settings/notify').set({ slackBotToken: tok, slackBotBy: who.email, slackBotAt: Date.now() }, { merge: true }); NOTIFY.forget(); return send(res, 200, await LESSONS.linkSlack(ctx.db)); }
      if (route === 'GET /admin/ai') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const st = await IDEAS.settings(ctx.db, true); return send(res, 200, { ready: /^sk-ant-/.test(String(st.anthropicKey || '')), by: st.by || '', at: st.at || 0 }); }
      if (route === 'POST /admin/ai') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const k = S.clean(b.anthropicKey, 250); if (!/^sk-ant-[A-Za-z0-9_-]{30,}$/.test(k)) throw S.err(400, 'key', 'That does not look like an Anthropic API key (it starts with sk-ant-).'); await ctx.db.doc('settings/ai').set({ anthropicKey: k, by: who.email, at: Date.now() }, { merge: true }); IDEAS.forget(); return send(res, 200, { ready: true }); }
      if (route === 'POST /admin/coachalerts/link') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await LESSONS.linkSlack(ctx.db)); }
      // the weekly contact tracker (Nov 2): JustCall → ticks, the Friday reminder, who has a JustCall seat — directors and owners
      if (route === 'POST /admin/contacts/sync') { if (!who.director) throw S.err(403, 'director', 'Directors and owners only.'); const out = await CONTACTS.sync(ctx.db, { log }); logger.info('contacts sync', Object.assign({ by: who.email }, out)); return send(res, 200, out); }
      /* owners only: what the AI would flag from the chats right now; dry by default, nothing is sent and nothing is kept */
      if (route === 'GET /admin/chatmood') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await require('./lib/chatmood').recent(ctx.db)); }
      if (route === 'POST /admin/chatmood/run') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const out = await require('./lib/chatmood').run(ctx.db, { dry: b.send !== true, tell: (email, text) => TEAM.direct(ctx.db, email, text), tellDesk: (text) => NOTIFY.slack(ctx.db, 'desk', '*Family mood* — from the chats', [text]) }); logger.info('chat mood run', { by: who.email, send: b.send === true, read: out.read }); return send(res, 200, out); }
      if (route === 'POST /admin/contacts/nudge') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await CONTACTS.nudge(ctx.db, { dry: b.dry === true })); }
      if (route === 'GET /admin/contacts/justcall') { if (!who.director) throw S.err(403, 'director', 'Directors and owners only.'); return send(res, 200, await CONTACTS.justcallUsers(ctx.db)); }
      // what families booked from their calendar and is not on a court yet; parent news (Nov 19, 2026)
      if (route === 'GET /admin/family-privates') return send(res, 200, await COACHCAL.deskList(ctx.db));
      if (route === 'POST /admin/court-holds') return send(res, 200, await COURTS.dayHolds(ctx.db, S.clean(b.date, 12)));
      if (route === 'POST /admin/family-privates/done') { const out = await COACHCAL.done(ctx.db, Object.assign({}, who, { admin: true }), b, privateDeps(ctx.db, stripe)); logger.info('private done (admin)', { by: who.email, id: out.id, bill: out.bill && out.bill.state }); return send(res, 200, out); }
      if (route === 'POST /admin/family-privates/mark') return send(res, 200, await COACHCAL.deskMark(ctx.db, who, b));
      /* notifications for the parents (Nov 22, 2026): weather, events, camps, sent now or at a time, with a reminder the evening before */
      if (route === 'GET /admin/notices') return send(res, 200, await NOTICES.list(ctx.db, who));
      if (route === 'POST /admin/notices' || route === 'POST /admin/notices/count' || route === 'POST /admin/notices/cancel' || route === 'POST /admin/notices/settings') {
        if (!(who.owner || who.admin || who.director || who.role === 'desk')) throw S.err(403, 'notices', 'Parent notifications are sent by the owners, the directors and the front desk.');
        if (route.endsWith('/count')) return send(res, 200, await NOTICES.count(ctx.db, b));
        if (route.endsWith('/settings')) { if (!who.owner) throw S.err(403, 'owner', 'Owners switch the automatic ones.'); const o = await NOTICES.saveSettings(ctx.db, who, b); logger.info('parent notices settings', Object.assign({ by: who.email }, o)); return send(res, 200, o); }
        const out = route.endsWith('/cancel') ? await NOTICES.cancel(ctx.db, who, b) : await NOTICES.create(ctx.db, who, b);
        logger.info('parent notice ' + (route.endsWith('/cancel') ? 'cancelled' : out.scheduled ? 'scheduled' : 'sent'), { by: who.email, id: out.id || S.clean(b.id, 60), stats: out.stats || null });
        return send(res, 200, out);
      }
      if (route === 'GET /admin/news') return send(res, 200, await NEWS.list(ctx.db));
      if (route === 'POST /admin/news' || route === 'POST /admin/news/remove') {
        if (!(who.owner || who.admin || who.director || who.role === 'desk')) throw S.err(403, 'news', 'Parent news is posted by the owners, the directors and the front desk.');
        const out = route === 'POST /admin/news' ? await NEWS.add(ctx.db, who, b) : await NEWS.remove(ctx.db, who, b);
        logger.info('parent news ' + (route.endsWith('/remove') ? 'removed' : 'added'), { by: who.email, id: out.id || S.clean(b.id, 60), told: out.told || null });
        return send(res, 200, out);
      }
      if (route === 'POST /admin/lesson/booked') return send(res, 200, await LESSONS.booked(ctx.db, who, b));        // a private was booked: the coach hears it
      if (route === 'POST /admin/lesson/cancelled') return send(res, 200, await LESSONS.cancelled(ctx.db, who, b));
      if (route === 'GET /admin/backup') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await BACKUP.status()); }                 // the nightly copies of the database
      /* Books, step 2 (F-163, Dec 22, 2026): the real Stripe fee and the payout of each payment. Read only at Stripe. Owners and admins, as Books. */
      if (route === 'GET /admin/books/stripe') { if (!(who.owner || who.admin)) throw S.err(403, 'admin', 'Owners and admins only.'); const F = require('./lib/booksfees'); const out = await F.read(stripe, { days: req.query && req.query.days }); logger.info('books: fees and payouts read', { by: who.email, ok: out.ok, count: out.count || 0, step: out.step || '', need: out.need || '' }); return send(res, 200, out.ok ? Object.assign({}, out, { rows: undefined, csv: F.csv(out) }) : out); }
      if (route === 'GET /admin/rentals/top') { if (!(who.owner || who.admin)) throw S.err(403, 'admin', 'Owners and admins only.'); return send(res, 200, await require('./lib/rentbook').top(ctx.db)); }   // Books: the rentals booked in the app
      /* Data health check (F-123 to F-129, Dec 21, 2026): one read-only pass over the roster for a person to fix. Owners, Admin and the front desk. */
      if (route === 'GET /admin/health') { if (!seesBilling) throw S.err(403, 'desk', 'That list is for the front desk and the owners.'); const H = require('./lib/health'); const r = await H.check(ctx.db); logger.info('data health check', Object.assign({ by: who.email }, r.counts)); return send(res, 200, Object.assign(r, { csv: H.csv(r) })); }
      /* Clients waiting (owners' call, Dec 21, 2026): Olivia's list of families who have not heard from a person, and the owners' two switches. Owners only. */
      if (route === 'GET /admin/waiting') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await require('./lib/waiting').view(ctx.db, { fresh: req.query && req.query.fresh === '1' })); }
      if (route === 'POST /admin/waiting/alert') { const out = await require('./lib/waiting').save(ctx.db, who, b); logger.info('waiting alert', { by: who.email, list: out.list, perFamily: out.perFamily }); return send(res, 200, out); }
      if (route === 'GET /admin/backup/state') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await BACKUP.state(ctx.db)); }       // one line per part, for the Dashboard
      if (route === 'POST /admin/backup/drive') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await DRIVECOPY.connect(ctx.db, who, b)); }   // an owner gives the Drive folder
      if (route === 'POST /admin/backup/stripe/run') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); const X = require('./lib/stripeexport'); return send(res, 200, await X.run(stripe, {})); }   // the Stripe copy, now (read only at Stripe)
      if (route === 'POST /admin/backup/drive/run') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await DRIVECOPY.run(ctx.db, { maxMs: 40000 })); }   // copy now (a short pass)
      if (route === 'POST /admin/backup') { if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); return send(res, 200, await BACKUP.run(log)); }                  // one now
      if (route === 'GET /admin/catalog') return send(res, 200, Object.assign({ mode: mode(key) }, await SYNC.checkCatalog(stripe)));
      /* Programs & prices, step 2 (owner, Dec 22, 2026): the one-time prices an owner may change, and the change itself. */
      if (route === 'GET /admin/prices') { if (!(who.owner || who.admin)) throw S.err(403, 'owner', 'The price list is for the owners.'); return send(res, 200, { canEdit: !!who.owner, items: PRICEEDIT.list(CAL.todayET()) }); }
      if (route === 'POST /admin/prices/change') {
        if (!who.owner) throw S.err(403, 'owner', 'Only an owner changes a price.');
        const out = await PRICEEDIT.change(stripe, ctx.db, who, b);
        logger.info('price changed', { by: who.email, lookup: out.lookup, was: out.was, price: out.price, same: !!out.same });
        return send(res, 200, out);
      }
      if (route === 'POST /admin/catalog/sync') {
        // Makes the Stripe account behind the key carry the catalog: start-month products, family-facing descriptions, the portal. Never prices.
        if (!who.owner) throw S.err(403, 'owner', 'Only an owner can change the Stripe catalog.');
        const lines = []; const out = await SYNC.syncCatalog(stripe, (l) => lines.push(l));
        logger.info('catalog sync', { by: who.email, mode: mode(key), created: out.done.created, updated: out.done.updated });
        return send(res, 200, Object.assign({ mode: mode(key), log: lines }, out));
      }
      // Moving the families over from Play by Point: the list with who has enrolled, the front desk's edits, the one-time import.
      /* R-022 (Dec 18, 2026): the renewal list. Read-only: what each monthly plan will be charged next and when, what is on hold,
         paused, ending or unpaid, and the families' open requests beside it. Seen by the same people who see billing. */
      if (route === 'GET /admin/renewals') {
        if (!seesBilling) throw S.err(403, 'admin', 'Admin only.');
        const ov = await ADMIN.overview(stripe); let reqs = []; try { reqs = (await ctx.db.collection('familyRequests').get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})); } catch (e) { reqs = []; }
        return send(res, 200, Object.assign(RENEWALS.list(ov.subscriptions, reqs, CAL.todayET(), { tests: req.query && req.query.tests === '1', approved: await RENEWALS.approvedSet(ctx.db) }), { approval: await RENEWALS.config(ctx.db) }));
      }
      /* The approval step (owner rule, Dec 18, 2026): a monthly plan is charged only once Admin approved it. Switched off by default.
         approve: whoever may change money (owners, administrators, the Billing page). settings: the owners switch it on and off. */
      if (route === 'POST /admin/renewals/approve') {
        if (!(who.owner || who.admin || who.billing)) throw S.err(403, 'billing', 'Renewals are approved by the owners, the administrators and whoever holds the Billing page.');
        const out = await RENEWALS.approve(stripe, ctx.db, who, b, CAL.todayET(), (l) => logger.info('billing: ' + l));
        logger.info('renewals approved', { by: who.email, approved: out.approved.length, charged: out.charged.length, failed: out.failed.length });
        return send(res, 200, out);
      }
      if (route === 'GET /admin/renewals/settings' || route === 'POST /admin/renewals/settings') {
        if (route === 'GET /admin/renewals/settings') { if (!seesBilling) throw S.err(403, 'admin', 'Admin only.'); return send(res, 200, await RENEWALS.config(ctx.db)); }
        if (!who.owner) throw S.err(403, 'owner', 'Only an owner switches renewal approval on or off.');
        const cfg = await RENEWALS.setConfig(ctx.db, who, b); logger.info('renewal approval settings', { by: who.email, on: cfg.on, tests: cfg.tests }); return send(res, 200, cfg);
      }
      if (route === 'GET /admin/switch') { const ov = await ADMIN.overview(stripe); return send(res, 200, Object.assign({ mode: mode(key) }, await SWITCH.list(ov.subscriptions, ov.today))); }
      if (route === 'POST /admin/switch/update') return send(res, 200, { ok: true, row: await SWITCH.update(b.id, b, who.email) });
      if (route === 'POST /admin/switch/import') { if (!who.owner) throw S.err(403, 'owner', 'Only an owner can import the roster.'); const out = await SWITCH.importRows(Array.isArray(b.rows) ? b.rows.slice(0, 400) : [], who.email); logger.info('switch import', Object.assign({ by: who.email }, out)); return send(res, 200, out); }
      // The parents' details from Monday's ACCOUNTING board: every family the academy has had, into the roster. Owners only; preview first.
      if (route === 'POST /admin/monday/preview') { if (!who.owner) throw S.err(403, 'owner', 'Only an owner can read the Monday board.'); return send(res, 200, await MONDAY.preview(ctx.db)); }
      if (route === 'POST /admin/monday/import') {
        if (!who.owner) throw S.err(403, 'owner', 'Only an owner can import from Monday.');
        const out = await MONDAY.importAll(ctx.db, who.email);
        FEED.forget(); FAMILY.forgetParents();
        logger.info('monday import', { by: who.email, matched: out.matched, contacts: out.contactsWritten, created: out.created, skipped: out.skipped, writes: out.writes });
        return send(res, 200, out);
      }
      if (route === 'POST /admin/roster/remove') {
        // A record the engine filed (a test, a mistake) goes away with its parent details, ledger lines and anything queued for Monday. Owners only.
        if (!who.owner) throw S.err(403, 'owner', 'Only an owner can remove a record.');
        const out = await REMOVE.removeRecord(ctx.db, stripe, S.clean(b.player, 60), { log, by: who.email });
        logger.info('record removed', Object.assign({ by: who.email }, out));
        return send(res, 200, Object.assign({ ok: true }, out));
      }
      // Messages: texts to families from the front desk (owners, administrators, the front desk; coaches read the history of their groups)
      if (route === 'GET /admin/sms/recipients') { SMS.requireTexting(who); const [line, settings, players] = await Promise.all([SMS.line(ctx.db), SMS.settings(ctx.db), SMS.recipientsForList(ctx.db)]); return send(res, 200, { who: { email: who.email, name: who.name, texting: who.texting }, line, settings, players }); }
      if (route === 'GET /admin/sms/history') return send(res, 200, Object.assign({ texting: who.texting }, await SMS.history(ctx.db, who, req.query || {})));
      if (route === 'GET /admin/sms/player') { const pid = S.clean(req.query.id, 60); const r = await SMS.recipient(ctx.db, pid); const h = await SMS.history(ctx.db, who, { player: pid, limit: 20 }); return send(res, 200, { recipient: r, logs: h.logs, batches: h.batches }); }
      if (route === 'POST /admin/sms/settings') { SMS.requireTexting(who); return send(res, 200, await SMS.saveSettings(ctx.db, b, who.email)); }
      if (route === 'POST /admin/sms/optin') { SMS.requireTexting(who); const set = await SMS.setOptIn(ctx.db, S.clean(b.player, 60), b.optIn === true, { source: 'staff', by: who.email, phone: b.phone }); logger.info('sms consent', { by: who.email, player: b.player, optIn: set.optIn }); return send(res, 200, { ok: true, consent: set, recipient: await SMS.recipient(ctx.db, S.clean(b.player, 60)) }); }
      if (route === 'POST /admin/sms/optin-roster') { if (!who.owner) throw S.err(403, 'owner', 'Only an owner can opt the roster in.'); const out = await SMS.optInRoster(ctx.db, who); logger.info('sms consent roster', Object.assign({ by: who.email }, out)); return send(res, 200, Object.assign({ ok: true }, out)); }
      if (route === 'POST /admin/sms/test') { const out = await SMS.testSend(ctx.db, who, b.phone, b.body); logger.info('sms test', Object.assign({ by: who.email }, out)); return send(res, 200, out); }
      if (route === 'POST /admin/sms/send') { const out = await SMS.send(ctx.db, who, b); logger.info('sms batch', Object.assign({ by: who.email }, out)); return send(res, 200, out); }
      if (route === 'POST /admin/sms/continue') { SMS.requireTexting(who); return send(res, 200, await SMS.continueBatch(ctx.db, S.clean(b.batch, 60))); }
      if (route === 'POST /admin/sms/hide') return send(res, 200, await SMS.hideBatch(ctx.db, who, S.clean(b.batch, 60)));
      if (route === 'POST /admin/sms/thread') return send(res, 200, await SMS.threadAction(ctx.db, who, S.clean(b.thread, 80), S.clean(b.action, 20)));
      if (route === 'POST /admin/sms/retry') { SMS.requireTexting(who); return send(res, 200, await SMS.retryBatch(ctx.db, S.clean(b.batch, 60))); }
      // ── everything below moves money or a family's plan: owners, administrators and the Billing page only ──
      ADMIN.requireBilling(who);
      if (route === 'POST /admin/portal') { const c = S.clean(b.customer, 60); if (!/^cus_/.test(c)) throw S.err(400, 'customer', 'customer id required'); return send(res, 200, { url: await S.portalUrl(stripe, c, SITE + '/backend') }); }
      if (route === 'POST /admin/hold') {
        const id = subIdOf(b); const on = b.hold === true; const today = CAL.todayET();
        const sub = await stripe.subscriptions.update(id, { metadata: { hold: on ? 'true' : '', hold_since: on ? today : '', hold_by: who.email, hold_invoice: '' } });
        logger.info('hold', { id, on, by: who.email });
        const p = await ROSTER.setPlan(ctx.db, id, on ? { hold: true, holdReason: 'staff', holdSince: today, holdBy: who.email, holdInvoice: '', invoiceUrl: '' } : { hold: false, holdReason: '', holdSince: '', holdBy: who.email, holdInvoice: '', invoiceUrl: '' }, { log });
        const fam = await familyOfSub(stripe, sub);
        await ROSTER.tell(ctx.db, on ? 'hold' : 'released', p, { reason: 'staff', by: who.name || who.email, phone: fam.phone, player: (sub.metadata || {}).player || '' });
        return send(res, 200, { ok: true, player: p ? p.id : null });
      }
      if (route === 'POST /admin/cancel') {
        const id = subIdOf(b); const today = CAL.todayET();
        let sub, endsOn = null;
        if (b.now === true) { sub = await stripe.subscriptions.cancel(id, { cancellation_details: { comment: 'Cancelled by ' + who.email } }); endsOn = today; }
        else { sub = await stripe.subscriptions.update(id, { cancel_at_period_end: true, metadata: { cancel_by: who.email } }); const end = S.periodEnd(sub); endsOn = end ? CAL.dateOfUnixET(end) : null; }
        logger.info('cancel', { id, now: b.now === true, by: who.email });
        const p = await ROSTER.setPlan(ctx.db, id, b.now === true ? { status: 'canceled', hold: false, endsOn, cancelledReason: 'staff', cancelledBy: who.email } : { endsOn, cancelledReason: 'staff', cancelledBy: who.email }, { log });
        const fam = await familyOfSub(stripe, sub);
        await ROSTER.tell(ctx.db, 'cancelled', p, { reason: 'staff', by: who.name || who.email, endsOn, phone: fam.phone, player: (sub.metadata || {}).player || '' });
        return send(res, 200, { ok: true, endsOn, player: p ? p.id : null });
      }
      /* Test tools (plan row R-037, Dec 16, 2026). Only a plan of the Tester Program; a real family's plan is refused.
         renew: charge the next period now (the cycle restarts today), so a renewal is seen in a minute instead of a month.
         fail:  take every saved card off that test family, so the next charge really fails and the late chain runs; the family adds a card again to recover. */
      /* Test tool (Dec 17, 2026): the training days of a Tester Program plan, so the fixed-days flows (make-up, make-up day) can be
         tested without a new payment. Tester plans only; the plan's own record and the player's days change together; the price does not. */
      if (route === 'POST /admin/test/days') {
        if (!who.owner) throw S.err(403, 'owner', 'Owners only.');
        const id = subIdOf(b); const sub0 = await stripe.subscriptions.retrieve(id);
        if (String((sub0.metadata || {}).program) !== 'tester') throw S.err(403, 'tester_only', 'This works on a Tester Program plan only.');
        const ok = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']; const days = (Array.isArray(b.days) ? b.days : []).map((d) => String(d).slice(0, 3)).map((d) => d.charAt(0).toUpperCase() + d.slice(1).toLowerCase()).filter((d, i, a) => ok.includes(d) && a.indexOf(d) === i).sort((x, y) => ok.indexOf(x) - ok.indexOf(y));
        if (!days.length) throw S.err(400, 'days', 'Pick at least one day, Monday to Friday.');
        await stripe.subscriptions.update(id, { metadata: { days: days.join(',') } });
        const snap = await ctx.db.collection('players').where('enroll.subscription', '==', id).get(); let n = 0;
        for (const d of snap.docs) { await d.ref.set({ enroll: { days } }, { merge: true }); n++; }
        logger.info('test days set', { by: who.email, subscription: id, days: days.join(','), players: n });
        return send(res, 200, { ok: true, days, players: n });
      }
      /* Test tools (Dec 17, 2026, Lorenzo: "see billing work today"): the late-fee check (after the 5th) and the pause check (the 10th), run now
         on ONE Tester plan whose renewal is unpaid. The same job as every morning, with the day set to that step. Tester plans only. */
      if (route === 'POST /admin/test/step') {
        if (!who.owner) throw S.err(403, 'owner', 'Owners only.');
        const id = subIdOf(b); const sub0 = await stripe.subscriptions.retrieve(id);
        if (String((sub0.metadata || {}).program) !== 'tester') throw S.err(403, 'tester_only', 'This works on a Tester Program plan only.');
        const step = b.step === 'hold' ? 'hold' : 'fee';
        const rep = await JOBS.applyLatePolicy(stripe, CAL.todayET(), log, { db: ctx.db, mode: ctx.mode, onlySub: id, simStep: step });
        logger.info('test late step', { id, step, by: who.email, fees: rep.lateFees.length, holds: rep.holds.length, errors: rep.errors.length });
        return send(res, 200, { ok: true, step, unpaid: rep.failed.length + rep.lateFees.length + rep.holds.length > 0 || rep.checked > 0, notices: rep.failed.length, lateFees: rep.lateFees.length, holds: rep.holds.length, errors: rep.errors.map((e) => e.error).slice(0, 3) });
      }
      if (route === 'POST /admin/test/renew' || route === 'POST /admin/test/fail') {
        const id = subIdOf(b); const sub0 = await stripe.subscriptions.retrieve(id);
        if (String((sub0.metadata || {}).program) !== 'tester') throw S.err(403, 'tester_only', 'This works on a Tester Program plan only.');
        if (!['active', 'past_due', 'trialing'].includes(sub0.status)) throw S.err(400, 'not_running', 'That test plan is not running.');
        const cust = S.customerId(sub0.customer);
        if (route === 'POST /admin/test/renew') {
          /* With no card left on the family (after "Make the next renewal fail") Stripe refuses the renewal outright instead of
             making an unpaid invoice (Dec 18, 2026, R-006). Asked again as "leave it unpaid", the invoice is made and stays open,
             which is what a real failed renewal leaves behind: the late-fee and pause steps then have something to work on. */
          let unpaid = false;
          try { await stripe.subscriptions.update(id, { billing_cycle_anchor: 'now', proration_behavior: 'none' }); }
          catch (e) { if (!/no attached payment source|default payment method/i.test(String(e && e.message))) throw e;
            await stripe.subscriptions.update(id, { billing_cycle_anchor: 'now', proration_behavior: 'none', payment_behavior: 'default_incomplete' }); unpaid = true; }
          /* a real family hears about a failed renewal the day after; on the test plan the same notice goes at once, so the chain can be read in one sitting (R-006) */
          let notices = 0; if (unpaid) { try { const rep = await JOBS.applyLatePolicy(stripe, CAL.todayET(), log, { db: ctx.db, mode: ctx.mode, onlySub: id, simStep: 'notice' }); notices = rep.failed.length; } catch (e) { logger.error('test renew notice', { id, error: String(e && e.message) }); } }
          logger.info('test renew', { id, by: who.email, unpaid, notices });
          return send(res, 200, { ok: true, did: 'renew', unpaid, notices });
        }
        const pms = await stripe.paymentMethods.list({ customer: cust, type: 'card', limit: 20 }); let removed = 0;
        for (const pm of (pms.data || [])) { await stripe.paymentMethods.detach(pm.id); removed++; }
        logger.info('test fail', { id, removed, by: who.email });
        return send(res, 200, { ok: true, did: 'fail', removed });
      }
      /* The session ledger of one player for one month (plan R-001): read only, built from the package days, the family's day
         changes and the coaches' posted lists. */
      /* The sibling discount (R-094): owners read and set the percentage; 0 turns it off. New plans only; a plan already running keeps what it has. */
      /* Billed in the app, and invited to it: per program and per family, off by default (Dec 17, 2026, brief c-3). Owners only.
         The invitation is one e-mail to one family, sent by an owner's click: there is no bulk send. */
      if (route === 'GET /admin/inapp' || route === 'POST /admin/inapp') {
        if (!who.owner) throw S.err(403, 'owner', 'Owners only.');
        const ref = ctx.db.doc('settings/billing'); const mailOk = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
        if (route === 'POST /admin/inapp') {
          const cur = await FAMILY.inAppSettings(ctx.db); const which = b.which === 'invite' ? 'invite' : 'inApp'; const set = cur[which];
          if (b.program) { const pr = CAT.program(S.clean(b.program, 40)); if (!pr) throw S.err(400, 'program', 'Which program?'); if (b.on === true) set.programs[pr.id] = true; else delete set.programs[pr.id]; }
          if (b.family) { const e = String(b.family).trim().toLowerCase(); if (!mailOk(e)) throw S.err(400, 'email', 'A valid e-mail.'); if (b.on === true) set.families[e] = true; else delete set.families[e]; }
          await ref.set({ [which]: set, [which + 'By']: who.email, [which + 'At']: Date.now() }, { merge: true });
          logger.info('in-app switch', { which, program: S.clean(b.program, 40), family: !!b.family, on: b.on === true, by: who.email });
        }
        const now = await FAMILY.inAppSettings(ctx.db);
        return send(res, 200, Object.assign(now, { programs: CAT.PROGRAMS.filter((x) => !x.hidden && (x.plans || []).length).map((x) => ({ id: x.id, name: x.short || x.name })) }));
      }
      if (route === 'POST /admin/inapp/invite') {
        if (!who.owner) throw S.err(403, 'owner', 'Owners only.');
        const e = String(b.family || '').trim().toLowerCase(); const now = await FAMILY.inAppSettings(ctx.db);
        if (now.invite.families[e] !== true) throw S.err(400, 'off', 'Turn the invitation on for this family first.');
        await MAIL.send(ctx.db, { to: e, subject: 'Your ProWorld Academy account is ready', text: ['Hello,', '', 'Your family account at ProWorld Academy is ready. In it you see the schedule, mark a day your player cannot come, book a make-up, a private lesson or a court, and see your billing.', '', 'Open it here and sign in with this e-mail address:', ROSTER.SITE + '/family', '', 'Questions: reply to this e-mail or call (561) 403-0008.', '', 'ProWorld Academy', 'Individually built. Fully connected.'].join('\n') });
        await ctx.db.doc('settings/billing').set({ invited: { [e.replace(/\./g, ',')]: Date.now() } }, { merge: true });
        logger.info('family invited', { by: who.email });
        return send(res, 200, { ok: true });
      }
      /* How many players a session takes (Dec 17, 2026, brief 2B, R-086): the room the make-up picker counts against. Owners set it:
         one number for every group, and one per group where it differs. Empty means open (no limit). */
      /* A plan request (pause, cancel, change of days) is approved before it is done (brief 2G): the family sees the status and is told. */
      if (route === 'POST /admin/request/approve') {
        const ref = ctx.db.doc('familyRequests/' + S.clean(b.id, 80)); const d = await ref.get(); if (!d.exists) throw S.err(404, 'request', 'That request is not on file.');
        const r = d.data() || {};
        /* a make-up asked after 6 PM the day before is decided by the director of the program, Admin if nobody does (owners, Dec 20, 2026) */
        if (!(who.owner || who.admin || who.role === 'desk' || who.billing || (r.kind === 'makeup' && who.director))) throw S.err(403, 'admin', 'Admin only.');
        if ((r.state || 'open') !== 'open') throw S.err(400, 'done', 'That request is already done.');
        /* Row 267 (Dec 18, 2026): approving "Cancel the plan" ends the plan itself, at the end of the time already paid; one approval does both.
           The plan is ended FIRST: if Stripe refuses, the request is not marked approved. Nothing is charged. */
        if (r.kind === 'cancel') {
          const CR = require('./lib/cancelreq');
          const out = await CR.endPlan(stripe, ctx.db, who, Object.assign({ id: d.id }, r), { setPlan: (id, patch) => ROSTER.setPlan(ctx.db, id, patch, { log }), tell: async (p, sub, endsOn) => { const fam = await familyOfSub(stripe, sub); await ROSTER.tell(ctx.db, 'cancelled', p, { reason: 'family', by: who.name || who.email, endsOn, phone: fam.phone, player: (sub.metadata || {}).player || '' }); } });
          const shortC = r.playerName ? ROSTER.shortName(r.playerName) : 'your player';
          if (out.ended) {
            const reply = out.endsOn ? `The plan ends on ${CR.nice(out.endsOn)}. Sessions go on until then and nothing is charged after it.` : 'The plan is ended. Nothing more is charged.';
            await ref.set({ status: 'approved', approvedAt: Date.now(), approvedBy: who.email, state: 'done', reply, repliedAt: Date.now(), repliedBy: who.email, planEnded: true, endsOn: out.endsOn || null }, { merge: true });
            if (r.email) { try { const said = `Your request to cancel the plan for ${shortC} is approved. ${reply}`; await schedDeps(ctx.db).tellFamily(r.email, { subject: 'ProWorld: your request is approved', text: `${said}\n\nProWorld Academy`, push: { title: 'Request approved', body: NOTICES.pushBody(said), url: '/family#requests', tag: 'request' } }); } catch (e) { /* the status shows in the app */ } }
            logger.info('family cancel request approved, plan ended', { id: d.id, by: who.email, endsOn: out.endsOn, already: !!out.already });
            return send(res, 200, { ok: true, ended: true, endsOn: out.endsOn || null, already: !!out.already });
          }
          await ref.set({ status: 'approved', approvedAt: Date.now(), approvedBy: who.email, planEnded: false, planWhy: out.why }, { merge: true });
          if (r.email) { try { const said = `Your request to cancel the plan for ${shortC} is approved. Admin makes the change and marks it done in the app.`; await schedDeps(ctx.db).tellFamily(r.email, { subject: 'ProWorld: your request is approved', text: `${said}\n\nProWorld Academy`, push: { title: 'Request approved', body: said, url: '/family#requests', tag: 'request' } }); } catch (e) { /* the status shows in the app */ } }
          logger.info('family cancel request approved, plan NOT ended', { id: d.id, by: who.email, why: out.why });
          return send(res, 200, { ok: true, ended: false, why: out.why, asked: out.asked || null });
        }
        if (r.kind === 'makeup') {
          const ps = await ctx.db.doc('players/' + S.clean(r.player, 80)).get(); if (!ps.exists) throw S.err(404, 'player', 'That player is not on the roster.');
          const pl = Object.assign({ id: ps.id }, ps.data() || {});
          /* the same checks as a booking by the family (a make-up left, room in the session, the day open); only the 6 PM line is lifted */
          const out = await FAMILY.days(ctx.db, { email: r.email, name: r.name || '' }, { player: pl.id, action: 'makeup', date: r.when }, [pl], { approved: true });
          const shortM = ROSTER.shortName(pl.name || r.playerName || ''); const said = `The make-up for ${shortM} on ${NOTICES.dateWords(String(r.when))} is approved. ${shortM} is expected that day.`;
          await ref.set({ status: 'approved', approvedAt: Date.now(), approvedBy: who.email, state: 'done', reply: said, repliedAt: Date.now(), repliedBy: who.email }, { merge: true });
          if (r.email) { try { await schedDeps(ctx.db).tellFamily(r.email, { subject: 'ProWorld: the make-up is approved', text: `${said}\n\nProWorld Academy`, push: { title: 'Make-up approved', body: NOTICES.pushBody(said), url: '/family', tag: 'makeup' } }); } catch (e) { /* the status shows in the app */ } }
          logger.info('make-up request approved', { id: d.id, by: who.email, player: pl.id, date: r.when });
          return send(res, 200, { ok: true, booked: true, dates: out.dates || [] });
        }
        await ref.set({ status: 'approved', approvedAt: Date.now(), approvedBy: who.email }, { merge: true });
        const what = { pause: 'pause the plan', cancel: 'cancel the plan', days: 'change the training days', program: 'change the program or plan' }[r.kind] || 'make the change'; const short = r.playerName ? ROSTER.shortName(r.playerName) : 'your player';
        if (r.email) { try { const said = `Your request to ${what} for ${short} is approved. Admin makes the change and marks it done in the app.`; await schedDeps(ctx.db).tellFamily(r.email, { subject: 'ProWorld: your request is approved', text: `${said}\n\nProWorld Academy`, push: { title: 'Request approved', body: said, url: '/family#requests', tag: 'request' } }); } catch (e) { /* the status shows in the app */ } }
        logger.info('family request approved', { id: d.id, by: who.email, kind: r.kind });
        return send(res, 200, { ok: true });
      }
      /* A family request is marked done by Admin: the family is told behind the bell and by e-mail, with Admin's line if there is one (Dec 17, 2026: the parent screen says "you get a notice", and for Done nothing was sent). */
      if (route === 'POST /admin/request/done') {
        if (!(who.owner || who.admin || who.role === 'desk' || who.billing)) throw S.err(403, 'admin', 'Admin only.');
        const ref = ctx.db.doc('familyRequests/' + S.clean(b.id, 80)); const d = await ref.get(); if (!d.exists) throw S.err(404, 'request', 'That request is not on file.');
        const r = d.data() || {}; if ((r.state || 'open') !== 'open') return send(res, 200, { ok: true, already: true });
        const reply = S.clean(b.reply, 300);
        await ref.set({ state: 'done', reply, repliedAt: Date.now(), repliedBy: who.email }, { merge: true });
        const what = { pause: 'pause the plan', cancel: 'cancel the plan', days: 'change the training days', program: 'change the program or plan', court: 'reserve a court', private: 'book a private lesson', makeup: 'place a make-up day' }[r.kind] || ''; const short = r.playerName ? ROSTER.shortName(r.playerName) : '';
        if (r.email) { try { const said = `${what ? 'Your request to ' + what + (short ? ' for ' + short : '') : 'Your request'} is done.${reply ? ' Admin: ' + reply : ''}`; await schedDeps(ctx.db).tellFamily(r.email, { subject: 'ProWorld: your request is done', text: `${said}\n\nProWorld Academy`, push: { title: 'Request done', body: NOTICES.pushBody(said), url: '/family#requests', tag: 'request' } }); } catch (e) { /* the status shows in the app */ } }
        logger.info('family request done', { id: d.id, by: who.email, kind: r.kind });
        return send(res, 200, { ok: true });
      }
      /* Admin adds a make-up by hand, with a reason (brief 2C, R-030): same-month rule, the family is told, the reason is kept. */
      if (route === 'POST /admin/credit') {
        if (!(who.owner || who.admin || who.role === 'desk')) throw S.err(403, 'admin', 'Admin only.');
        const reason = S.clean(b.reason, 300); if (!reason) throw S.err(400, 'reason', 'Write the reason.');
        const snap = await ctx.db.doc('players/' + S.clean(b.player, 80)).get(); if (!snap.exists) throw S.err(404, 'player', 'Which player?');
        const p = Object.assign({ id: snap.id }, snap.data() || {});
        const g = await FAMILY.grantCredit(ctx.db, p, { source: 'admin', reason, by: who.email });
        let email = ''; try { const c = await ctx.db.doc(`players/${p.id}/private/contact`).get(); email = String((c.exists && (c.data() || {}).email) || '').trim().toLowerCase(); } catch (e) { email = ''; }
        const short = ROSTER.shortName(p.name); const until = CAL.MONTHS[CAL.parts(g.until).m].slice(0, 3) + ' ' + CAL.parts(g.until).d; const said = `${short} got 1 make-up from the academy, use by ${until}. Open the app and tap Book now.`;
        if (email) { try { await schedDeps(ctx.db).tellFamily(email, { subject: `ProWorld: a make-up for ${short}`, text: `${said}\n\nProWorld Academy`, push: { title: '1 make-up added', body: said, url: '/family', tag: 'credit-' + p.id } }); } catch (e) { /* the credit is on the account */ } }
        logger.info('credit added by hand', { by: who.email, player: p.id });
        return send(res, 200, { ok: true, until: g.until, told: !!email });
      }
      /* Test tool: the 25th's reminder for unused credits, now, for the players of ONE Tester plan */
      if (route === 'POST /admin/test/credit-reminder') {
        if (!who.owner) throw S.err(403, 'owner', 'Owners only.');
        const id = subIdOf(b); const sub0 = await stripe.subscriptions.retrieve(id);
        if (String((sub0.metadata || {}).program) !== 'tester') throw S.err(403, 'tester_only', 'This works on a Tester Program plan only.');
        const snap = await ctx.db.collection('players').where('enroll.subscription', '==', id).get(); const ids = snap.docs.map((d) => d.id);
        const cust = await stripe.customers.retrieve(S.customerId(sub0.customer)); const em = String((cust && cust.email) || '').toLowerCase();
        const out = await FAMILY.creditReminders(ctx.db, CAL.todayET(), schedDeps(ctx.db).tellFamily, { only: ids, force: true, emailOf: () => em });
        return send(res, 200, { ok: true, told: out.told.length, left: out.told.map((t) => t.left) });
      }
      if (route === 'GET /admin/capacity' || route === 'POST /admin/capacity') {
        if (!who.owner) throw S.err(403, 'owner', 'Owners only.');
        const ref = ctx.db.doc('settings/capacity'); const num = (v) => { const n = Number(v); return v === '' || v == null || !Number.isFinite(n) || n <= 0 ? null : Math.min(200, Math.round(n)); };
        if (route === 'POST /admin/capacity') { const g = {}; for (const k of ['ft', 'as', 'u10', 'tester']) { const n = num((b.groups || {})[k]); if (n) g[k] = n; } await ref.set({ default: num(b.default), groups: g, by: who.email, at: Date.now() }); logger.info('session capacity set', { by: who.email }); }
        const d = await ref.get(); const c = d.exists ? (d.data() || {}) : {};
        return send(res, 200, { default: c.default || null, groups: c.groups || {} });
      }
      if (route === 'GET /admin/sibling' || route === 'POST /admin/sibling') {
        if (!who.owner) throw S.err(403, 'owner', 'Owners only.');
        const ref = ctx.db.doc('settings/billing'); const base = Number(((CAL.RULES || {}).sibling || {}).percent || 0);
        if (route === 'POST /admin/sibling') {
          const n = Number(b.percent); if (!Number.isFinite(n) || n < 0 || n > 50) throw S.err(400, 'percent', 'A percentage from 0 to 50.');
          await ref.set({ siblingPercent: Math.round(n * 100) / 100, siblingBy: who.email, siblingAt: Date.now() }, { merge: true });
          logger.info('sibling discount set', { percent: n, by: who.email });
        }
        const d = await ref.get(); const v = d.exists ? (d.data() || {}).siblingPercent : undefined; const pct = v === undefined ? base : Number(v);
        /* the coupon the discount needs: made now if it is missing, so a refusal by Stripe is seen here and not by a family at checkout */
        let coupon = pct > 0 ? 'ready' : 'off'; if (pct > 0) { try { await CHECKOUT.siblingCoupon(stripe, pct); } catch (e) { coupon = 'Stripe did not accept the coupon: ' + String(e.message || e.type || '').slice(0, 240); logger.error('sibling coupon refused', { type: e.type, message: e.message }); } }
        return send(res, 200, { percent: pct, standard: base, coupon });
      }
      /* R-031 (Dec 18, 2026): a refund by Admin, with a reason. Owners and administrators (owner decision, Dec 18, 8:49 AM:
         "Owners and administrators for the refunds"). Nobody else: not the front desk, not the Billing page alone.
         charges: one family's paid lines, to pick from. refund: ask:true shows what would go back; without it the money goes back,
         the refund is written down and the family is e-mailed. log: every refund made here. */
      /* R-051: what the families answered, for the owners, the administrators and the directors */
      if (route === 'GET /admin/happiness') { if (!(who.owner || who.admin || who.director)) throw S.err(403, 'admin', 'The monthly check is read by the owners, the administrators and the directors.'); return send(res, 200, await HAPPY.list(ctx.db, CAL.todayET(), req.query && req.query.months)); }
      if (route === 'POST /admin/refund/charges' || route === 'POST /admin/refund' || route === 'GET /admin/refunds') {
        if (!(who.owner || who.admin)) throw S.err(403, 'refund', 'Refunds are made by the owners and the administrators.');
        if (route === 'GET /admin/refunds') return send(res, 200, { rows: await REFUNDS.log(ctx.db, 200) });
        const email = S.clean(b.email, 200).toLowerCase(); if (!email) throw S.err(400, 'family', 'Which family? Give the e-mail of the parent.');
        if (route === 'POST /admin/refund/charges') { const found = await FAMILY.findPlayers(ctx.db, stripe, email); const names = {}; (found.players || []).forEach((p) => { names[p.id] = p.name; }); const act = await BILLING.activity(stripe, found.customers, { names }); return send(res, 200, { email, items: (act.items || []).map((x) => ({ id: x.id, date: x.date, label: x.label, player: x.player, cents: x.cents, refunded: x.refunded || 0, status: x.status })) }); }
        const out = await REFUNDS.refund(stripe, ctx.db, who, b, { tellFamily: async (to, m) => { try { await PUSH.send(ctx.db, [to], m.push); } catch (e) { /* no phone on */ } await MAIL.send(ctx.db, { to, subject: m.subject, text: await helloName(ctx.db, to, m.text) }); } });
        if (!out.ask) logger.info('admin refund', { by: who.email, cents: out.cents });
        return send(res, 200, out);
      }
      /* The staff test's money back: an owner sees what is paid and not refunded on the test family, and refunds it all. */
      if (route === 'GET /admin/test/charges' || route === 'POST /admin/test/refund-all') {
        if (!who.owner) throw S.err(403, 'owner', 'Owners only.');
        const dry = route === 'GET /admin/test/charges';
        const out = await JOBS.refundTestCharges(stripe, { dry, by: who.email, log: (l) => logger.info(l) });
        if (!dry) logger.info('test refunds by owner', { refunded: out.refunded.length, cents: out.cents, by: who.email });
        return send(res, 200, { emails: JOBS.TEST_EMAILS, rows: (dry ? out.found : out.refunded).map((r) => ({ cents: r.cents, description: r.description, date: CAL.dateOfUnixET(r.created) })), cents: out.cents, errors: out.errors.map((e) => e.message) });
      }
      /* the month as the Admin page shows it: days on court per player and the package sessions left, counted by the engine (read only) */
      if (route === 'GET /admin/monthview') return send(res, 200, await require('./lib/adminview').month(ctx.db, S.clean(req.query.month, 8), String(req.query.packs || '').split(',').slice(0, 80), CAL.todayET()));
      /* a coach's walk-in on the Admin page: an owner approves a free one; the desk writes down a drop-in billed or a package session taken */
      /* R-016: an owner switches the 15-minute roster alert on or off */
      if (route === 'POST /admin/attendance/alerts') { const out = await ATTEND.setAlerts(ctx.db, who, b); logger.info('roster alerts switch', { by: who.email, on: out.on }); return send(res, 200, out); }
      if (route === 'POST /admin/walkin/decide') { const out = await ATTEND.decide(ctx.db, who, b); logger.info('walk-in decided', { by: who.email, id: out.id, status: out.status }); return send(res, 200, out); }
      if (route === 'POST /admin/walkin/settle') { const out = await ATTEND.settle(ctx.db, who, b); logger.info('walk-in settled', { by: who.email, id: out.id, status: out.status }); return send(res, 200, out); }
      /* the coaches' roster marks of one day, shown on the Admin attendance board (read only; anyone who holds the Admin page) */
      if (route === 'GET /admin/coachmarks') return send(res, 200, await ATTEND.marksOn(ctx.db, S.clean(req.query.date, 12)));
      if (route === 'GET /admin/ledger') {
        const pid = S.clean(req.query.player, 60); if (!pid) throw S.err(400, 'player', 'Which player?');
        const today = CAL.todayET(); const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : today.slice(0, 7);
        try { return send(res, 200, await LEDGER.forPlayer(ctx.db, pid, month, today)); } catch (e) { if (e.code === 'no_player') throw S.err(404, 'no_player', 'No such player.'); throw e; }
      }
      if (route === 'POST /admin/resume') {
        const id = subIdOf(b);
        const sub = await stripe.subscriptions.update(id, { cancel_at_period_end: false, metadata: { cancel_by: '' } });
        const p = await ROSTER.setPlan(ctx.db, id, { endsOn: null, cancelledReason: '', cancelledBy: '' }, { log });
        await ROSTER.tell(ctx.db, 'keep', p, { by: who.name || who.email, player: (sub.metadata || {}).player || '' });
        return send(res, 200, { ok: true, player: p ? p.id : null });
      }
      if (route === 'POST /admin/plan') {
        // A paid start month whose plan is missing (the family never reached the thank-you page): create it now, and file the player.
        const sid = S.clean(b.session, 80); if (!/^cs_/.test(sid)) throw S.err(400, 'session', 'session id required');
        const session = await stripe.checkout.sessions.retrieve(sid, { expand: ['payment_intent', 'customer'] });
        const sub = await CHECKOUT.ensureEnrollment(stripe, session, log);
        if (!sub) throw S.err(409, 'not_paid', 'That session is not a paid start-month payment.');
        const rec = await ROSTER.record(ctx.db, stripe, session, sub, { log, mode: ctx.mode });
        await SMS.consentFromSession(ctx.db, session, rec);
        return send(res, 200, { ok: true, subscription: sub.id, player: rec ? rec.player : null });
      }
      if (route === 'POST /admin/record') {
        // File (again) the roster record and the messages for any paid checkout — a staff retry when something was missed.
        const sid = S.clean(b.session, 80); if (!/^cs_/.test(sid)) throw S.err(400, 'session', 'session id required');
        const session = await stripe.checkout.sessions.retrieve(sid, { expand: ['payment_intent', 'customer', 'subscription'] });
        let sub = session.mode === 'subscription' && session.subscription && typeof session.subscription === 'object' ? session.subscription : null;
        if (!sub && CHECKOUT.isProgramPayment(session)) sub = await CHECKOUT.findEnrollment(stripe, S.customerId(session.customer), session.id);
        const rec = await ROSTER.record(ctx.db, stripe, session, sub, { log, mode: ctx.mode });
        await SMS.consentFromSession(ctx.db, session, rec);
        return send(res, 200, { ok: !!rec, player: rec ? rec.player : null, what: rec ? rec.what : null });
      }
      if (route === 'POST /admin/charge') { const out = await ADMIN.chargeOnFile(stripe, b, who); logger.info('charge on file', Object.assign({ by: who.email }, out)); return send(res, 200, out); }
      /* A customized plan for one ITF Pro player: an owner sets the monthly price; the family gets a Checkout link. Kept in customPlans. */
      if (route === 'POST /admin/custom-plan') {
        if (!who.owner) throw S.err(403, 'owner', 'A customized price is set by an owner.');
        let out; try { out = await CHECKOUT.createCustomSession(stripe, b, who); } catch (e) { if (e.status) throw e; logger.error('custom plan: Stripe refused', { type: e.type, message: e.message }); throw S.err(502, 'stripe', 'Stripe did not accept it: ' + String(e.message || e.type || 'no reason given').slice(0, 300)); }   // owners only: the real reason, not the family wording
        try { await ctx.db.collection('customPlans').add(Object.assign({}, out.record, { by: who.email, at: Date.now(), state: 'link sent' })); } catch (e) { logger.warn('custom plan: the record was not kept', { message: e.message }); }
        logger.info('custom plan link', { session: out.id, monthly: out.record.monthly, by: who.email });
        return send(res, 200, { url: out.url, id: out.id, monthly: out.record.monthly, label: out.record.label, player: out.record.player });
      }
      if (route === 'GET /admin/custom-plans') {
        if (!who.owner) throw S.err(403, 'owner', 'Owners only.');
        let rows = []; try { rows = (await ctx.db.collection('customPlans').get()).docs.map((d) => d.data() || {}).sort((x, y) => (y.at || 0) - (x.at || 0)).slice(0, 50).map((r) => ({ player: r.player, parent: r.parent, label: r.label, monthly: r.monthly, days: r.days || [], note: r.note, by: r.by, at: r.at })); } catch (e) { rows = []; }
        return send(res, 200, { rows });
      }
      if (route === 'POST /admin/enroll-link') { const out = await CHECKOUT.createMonthlySession(stripe, Object.assign({}, b, { by: 'staff:' + who.email }), await siblingOpts(ctx.db)); return send(res, 200, out); }
      if (route === 'POST /admin/notify-test') {
        if (!who.owner) throw S.err(403, 'owner', 'Only an owner can send the test messages.');
        return send(res, 200, await NOTIFY.test(ctx.db, S.clean(b.phone, 30)));
      }
      if (route === 'POST /admin/run-jobs') {
        if (!who.owner) throw S.err(403, 'owner', 'Only an owner can run the jobs by hand.');
        const today = /^\d{4}-\d{2}-\d{2}$/.test(b.today || '') ? b.today : CAL.todayET();
        const lines = []; const l2 = (l) => lines.push(l);
        const plans = !b.which || b.which === 'plans' ? await JOBS.convertPaidEnrollments(stripe, today, l2, ctx) : null;
        const credits = !b.which || b.which === 'credits' ? await JOBS.applyBreakCredits(stripe, today, l2, ctx) : null;
        const late = !b.which || b.which === 'late' ? await JOBS.applyLatePolicy(stripe, today, l2, ctx) : null;
        const holds = !b.which || b.which === 'holds' ? await JOBS.releaseHolds(stripe, today, l2, ctx) : null;
        const roster = !b.which || b.which === 'roster' ? await ROSTER.syncSubscriptions(ctx.db, (await ADMIN.overview(stripe)).subscriptions, { log: l2 }) : null;
        logger.info('jobs run by hand', { by: who.email, today, lines });
        return send(res, 200, { today, plans, credits, late, holds, roster, log: lines });
      }
      throw S.err(404, 'route', 'No such admin route.');
    }
    throw S.err(404, 'route', 'No such route.');
  } catch (e) { fail(res, e); }
});

exports.dailyBilling = onSchedule({ schedule: '5 5 * * *', timeZone: CAL.TZ, region: REGION, secrets: [STRIPE_SECRET_KEY], retryCount: 2, timeoutSeconds: 540, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  const key = STRIPE_SECRET_KEY.value();
  const stripe = S.stripeFor(key);
  const ctx = { db: DB.get(), mode: mode(key) };
  const today = CAL.todayET();
  const log = (l) => logger.info('billing: ' + l);
  try { const bk = await BILLING.backupSweep(stripe, log); if (bk.tried) logger.info('billing: backup cards', bk); } catch (e) { logger.error('backup cards failed', { message: e.message }); }   // before the late policy looks at what is still unpaid
  const plans = await JOBS.convertPaidEnrollments(stripe, today, log, ctx);
  const credits = await JOBS.applyBreakCredits(stripe, today, log, ctx);
  /* the approval step (switched off by default): after the break months are settled, before the late policy looks at what is unpaid */
  try {
    try { const dc = await DAYCHANGE.tick(stripe, ctx.db, today, log); if (dc.done || dc.errors) { log('day changes', dc); FEED.forget(); FAMILY.forgetParents(); } } catch (e) { log('day changes failed', { error: String(e && e.message) }); }   // R-059: a family's own change of days becomes the plan on its day
    const ren = await RENEWALS.tick(stripe, ctx.db, today, log);
    if (ren.on || ren.tests) logger.info('billing: renewals', { on: ren.on, tests: ren.tests, held: ren.held.length, waiting: ren.waiting.length, released: ren.released.length, charged: ren.charged.length, failed: ren.failed.length, errors: ren.errors.length });
    const words = RENEWALS.reminder(ren);
    if (words) { try { await NOTIFY.slack(ctx.db, 'desk', '*Renewals*', [words]); } catch (e) { /* the owners below */ } try { for (const e of await ownerEmails(ctx.db)) { try { await TEAM.direct(ctx.db, e, words); } catch (x) { /* next */ } } } catch (e) { /* tomorrow again */ } }
  } catch (e) { logger.error('renewal approval failed', { message: e.message }); }
  const late = await JOBS.applyLatePolicy(stripe, today, log, ctx);
  const holds = await JOBS.releaseHolds(stripe, today, log, ctx);
  try { const tr = await JOBS.refundTestCharges(stripe, { by: 'nightly', log }); if (tr.refunded.length || tr.errors.length) logger.info('billing: test refunds', { refunded: tr.refunded.length, cents: tr.cents, errors: tr.errors }); } catch (e) { logger.error('test refunds failed', { message: e.message }); }   // the staff test's money comes back every night
  let roster = { checked: 0, updated: [], finished: [] };
  try { roster = await ROSTER.syncSubscriptions(ctx.db, (await ADMIN.overview(stripe)).subscriptions, { log }); } catch (e) { logger.error('roster sync failed', { message: e.message }); }
  if (plans.created.length || plans.recorded.length || plans.errors.length) logger.info('dailyBilling plans', plans);
  /* the 25th: one reminder for every make-up not used yet this month (brief 2C) */
  try { const r = await FAMILY.weekReminders(ctx.db, today, schedDeps(ctx.db).tellFamily); if (r.checked) logger.info('week reminders', { checked: r.checked, told: r.told.length }); } catch (e) { logger.error('week reminders failed', { message: e.message }); }
  /* a package about to run out: 30 and 7 days before (owners, Dec 20, 2026) */
  try { const r = await FAMILY.packReminders(ctx.db, today, schedDeps(ctx.db).tellFamily); if (r.told.length) logger.info('package reminders', { checked: r.checked, told: r.told.length }); } catch (e) { logger.error('package reminders failed', { message: e.message }); }
  if (CAL.parts(today).d === 25) { try { const r = await FAMILY.creditReminders(ctx.db, today, schedDeps(ctx.db).tellFamily); logger.info('credit reminders', { checked: r.checked, told: r.told.length }); } catch (e) { logger.error('credit reminders failed', { message: e.message }); } }
  logger.info('dailyBilling done', { today, mode: ctx.mode, plans: { checked: plans.checked, created: plans.created.length, recorded: plans.recorded.length, errors: plans.errors.length }, credits: { checked: credits.checked, credited: credits.credited.length, paused: credits.paused.length, told: credits.told, errors: credits.errors.length }, late: { checked: late.checked, failed: late.failed.length, lateFees: late.lateFees.length, holds: late.holds.length, cancelled: late.cancelled.length, errors: late.errors.length }, holds: { checked: holds.checked, released: holds.released.length, errors: holds.errors.length }, roster: { checked: roster.checked, updated: roster.updated.length, finished: roster.finished.length } });
  if (plans.errors.length || credits.errors.length || late.errors.length || holds.errors.length) logger.error('dailyBilling errors', { plans: plans.errors, credits: credits.errors, late: late.errors, holds: holds.errors });
});

/* The nightly copy of the whole database to the backups bucket (lib/backup.js). 04:40 ET, after the billing run. */
/* 8:00 PM: the drop-in walk-ins of the day are charged to the card on file (owner, Dec 19, 2026). No retry by the scheduler: a run that
   failed half way is picked up by the next evening's run, which also looks at yesterday. */
exports.walkinCharges = onSchedule({ schedule: `0 ${WALKPAY.AUTO.charge_hour || 20} * * *`, timeZone: CAL.TZ, region: REGION, secrets: [STRIPE_SECRET_KEY], retryCount: 0, timeoutSeconds: 300, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const key = STRIPE_SECRET_KEY.value(); const db = DB.get(); const out = await WALKPAY.chargeDue(db, walkDeps(db, S.stripeFor(key)), CAL.todayET()); logger.info('walk-in charges', { looked: out.looked, charged: out.charged, failed: out.failed, skipped: out.skipped, cents: out.cents, off: !!out.off }); }
  catch (e) { logger.error('walkinCharges failed', { message: e.message }); }
});
// 3:50 every night, before the backup: accounts a family asked to delete seven days ago, and pauses whose five years are over (Dec 30, 2026)
exports.accountDeletions = onSchedule({ schedule: '50 3 * * *', timeZone: CAL.TZ, region: REGION, secrets: [STRIPE_SECRET_KEY], retryCount: 0, timeoutSeconds: 540, memory: '512MiB' }, async () => {
  try { await MEDIA.sweep(DB.get()); } catch (e) { logger.error('marketing answers sweep failed', { message: e.message }); }
  try { const db = DB.get(); const out = await CLOSING.tick(db, S.stripeFor(STRIPE_SECRET_KEY.value()), CAL.todayET(), closeDeps(db)); if (out.looked) logger.info('account deletions', { looked: out.looked, deleted: out.deleted, held: out.held }); if (out.errors.length) logger.error('account deletions failed', { errors: out.errors }); }
  catch (e) { logger.error('accountDeletions failed', { message: e.message }); }
});
exports.nightlyBackup = onSchedule({ schedule: '40 4 * * *', timeZone: CAL.TZ, region: REGION, retryCount: 2, timeoutSeconds: 300, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const out = await BACKUP.run((l) => logger.info('backup: ' + l)); logger.info('nightlyBackup started', out); }
  catch (e) { logger.error('nightlyBackup failed', { message: e.message }); await backupAlarm('The nightly copy of the database did not start: ' + e.message); throw e; }
  try { const a = await BACKUP.accounts((l) => logger.info('backup: ' + l)); logger.info('nightlyBackup accounts', a); }
  catch (e) { logger.error('nightlyBackup accounts failed', { message: e.message }); await backupAlarm('The nightly list of sign-in accounts was not written: ' + e.message); }
});
/* A failed backup tells the owners the same day (Locker Room direct message and a push), at most once a day per kind of failure. */
async function backupAlarm(text) {
  try { const db = DB.get(); const day = CAL.todayET(); const ref = db.doc('settings/backupState'); const st = (await ref.get()).data() || {}; const key = day + '|' + String(text).slice(0, 60);
    if (st.alarm === key) return; await ref.set({ alarm: key, alarmAt: Date.now() }, { merge: true });
    const emails = await ownerEmails(db); for (const e of emails) { try { await TEAM.direct(db, e, 'Backup: ' + text); } catch (err) { /* next */ } }
    try { if (emails.length) await PUSH.send(db, emails, { title: 'Backup problem', body: String(text).slice(0, 180), url: '/', tag: 'backup' }); } catch (err) { /* no phone on */ } }
  catch (e) { logger.error('backupAlarm failed', { message: e.message }); }
}
/* 05:00 ET: the Stripe copy (lib/stripeexport.js). Read only at Stripe. */
exports.backupStripe = onSchedule({ schedule: '0 5 * * *', timeZone: CAL.TZ, region: REGION, secrets: [STRIPE_SECRET_KEY], retryCount: 1, timeoutSeconds: 540, memory: '1GiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const X = require('./lib/stripeexport'); const out = await X.run(S.stripeFor(STRIPE_SECRET_KEY.value()), {}); const gone = await X.prune({}); logger.info('backupStripe', Object.assign({ pruned: gone }, out)); }
  catch (e) { logger.error('backupStripe failed', { message: e.message }); await backupAlarm('The nightly copy of Stripe (catalog, customers) failed: ' + e.message); }
});
/* 05:30 ET, after the export has finished: the copy into the owners' Google Drive folder (lib/drivecopy.js). Does nothing until an
   owner has connected the folder. It also checks that last night's database copy really finished. */
exports.backupToDrive = onSchedule({ schedule: '30 5 * * *', timeZone: CAL.TZ, region: REGION, retryCount: 1, timeoutSeconds: 540, memory: '1GiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  const db = DB.get();
  try { const st = await BACKUP.state(db); const dbPart = st.parts.find((p) => p.id === 'database'); if (dbPart && dbPart.late) await backupAlarm('Last night\'s copy of the database is missing or did not finish.'); } catch (e) { logger.error('backup state failed', { message: e.message }); }
  try { const out = await DRIVECOPY.run(db, { maxMs: 480000 }); logger.info('backupToDrive', out); }
  catch (e) { logger.error('backupToDrive failed', { message: e.message }); await backupAlarm('The copy to Google Drive failed: ' + e.message); }
});

/* Every ten minutes (Nov 22, 2026): the parent notifications that were given a time, the reminder the evening before an event, the camp reminders that go by themselves, and the texts still in the queue. */
exports.parentNotices = onSchedule({ schedule: '*/10 * * * *', timeZone: CAL.TZ, region: REGION, retryCount: 0, timeoutSeconds: 180, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const out = await NOTICES.tick(DB.get()); if (out.sent || out.reminders || out.camps || out.texts || out.error) logger.info('parentNotices', out); }
  catch (e) { logger.error('parentNotices failed', { message: e.message }); }
  /* R-050: a report a coach sent to the parents since the last look (lib/reportnotice.js): the bell line and a push, once, under the
     family's "Coach notes" switch; a parent with quiet nights is told after 6 am. */
  try {
    const db = DB.get(); const hr = Number(new Intl.DateTimeFormat('en-US', { timeZone: CAL.TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    const out = await require('./lib/reportnotice').run(db, {
      contact: async (pid) => { if (!pid) return {}; const [p, c] = await Promise.all([db.doc('players/' + pid).get(), db.doc(`players/${pid}/private/contact`).get()]); return { email: c.exists ? ((c.data() || {}).email || '') : '', name: p.exists ? ((p.data() || {}).name || '') : '' }; },
      wants: async (email) => { const f = await db.doc('familyPrefs/' + email).get(); return !(f.exists && (f.data() || {}).notes === false); },
      quietNow: async (email) => { if (!(hr >= 21 || hr < 6)) return false; const c = await db.doc('clients/' + email).get(); return c.exists && (c.data() || {}).quiet === true; },
      tell: async (email, m) => { try { await PUSH.send(db, [email], m); } catch (e) { /* no phone on */ } await NOTICES.personal(db, email, m); }
    }, Date.now());
    if (out.first || out.told || out.crowd || out.waiting) logger.info('report notices', out);
  } catch (e) { logger.error('report notices failed', { message: e.message }); }
});
/* Private-lesson reminders: the evening before and one hour before, to the family (opted in) and the coach (lib/lessons.js). */
// the weekly contact tracker: JustCall's texts and calls become the week's ticks (every two hours, 7 AM to 9 PM Delray Beach time)
exports.contactSync = onSchedule({ schedule: '17 7-21/2 * * *', timeZone: CAL.TZ, region: REGION, retryCount: 1, timeoutSeconds: 300, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const out = await CONTACTS.sync(DB.get(), { log: (l) => logger.info(l) }); logger.info('contactSync', out); }
  catch (e) { logger.error('contactSync failed', { message: e.message }); }
});
// the owners' "Clients waiting": at 5:00 PM the one list of the day; every 15 minutes the alert per family, only while an owner has it on. One line in the
// app per owner (TEAM.direct carries the phone's push with it): never a text or an e-mail.
exports.waitingAlert = onSchedule({ schedule: '*/15 7-19 * * *', timeZone: CAL.TZ, region: REGION, retryCount: 0, timeoutSeconds: 120, memory: '256MiB' }, async () => {
  const W = require('./lib/waiting'); const db = DB.get(); const tell = async (text) => { for (const e of await ownerEmails(db)) { try { await TEAM.direct(db, e, text); } catch (err) { /* next */ } } };
  try { const out = await W.alert(db, { tell }); if (out.on) logger.info('waitingAlert', out); } catch (e) { logger.error('waitingAlert failed', { message: e.message }); }
  try { if (Math.floor(require('./lib/coachcal').nowET().h) !== 17) return; const out = await W.daily(db, { tell }); logger.info('waiting 5 PM list', out); } catch (e) { logger.error('waiting 5 PM list failed', { message: e.message }); }
});
// every ten minutes, 6 AM to 9 PM: the tryouts set in Pipedrive appear on the Try-outs page, and whoever owes a step is told once (lib/tryouts.js)
exports.tryoutsTick = onSchedule({ schedule: '*/10 6-20 * * *', timeZone: CAL.TZ, region: REGION, retryCount: 0, timeoutSeconds: 180, memory: '256MiB' }, async () => {
  const T = require('./lib/tryouts'); const db = DB.get(); const deps = { tell: (e, text) => TEAM.direct(db, e, text) };
  try { const out = await T.sync(db, deps); if (out.added || out.moved || out.cancelled || out.back) logger.info('tryouts sync', out); } catch (e) { logger.error('tryouts sync failed', { message: e.message }); }
  try { const out = await T.sweep(db, deps); if (out.directors || out.gate || out.reminders || out.olivia) logger.info('tryouts told', out); } catch (e) { logger.error('tryouts sweep failed', { message: e.message }); }
  try { const out = await require('./lib/leaving').sweep(db, deps); if (out.notes) logger.info('leaving notes', out); } catch (e) { logger.error('leaving notes failed', { message: e.message }); }
  try { const out = await require('./lib/onboarding').sweep(db, deps); if (out.opened || out.told || out.alerts) logger.info('new families', out); } catch (e) { logger.error('new families sweep failed', { message: e.message }); }
});
// 8:40 every evening: the AI reads the day's chats between parents and coaches and tells the director about an unhappy and a very happy family (owner, Dec 20, 2026)
exports.chatMood = onSchedule({ schedule: '40 20 * * *', timeZone: CAL.TZ, region: REGION, retryCount: 0, timeoutSeconds: 300, memory: '512MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const db = DB.get(); const out = await require('./lib/chatmood').run(db, { tell: (email, text) => TEAM.direct(db, email, text), tellDesk: (text) => NOTIFY.slack(db, 'desk', '*Family mood* — from the chats', [text]) }); logger.info('chatMood', { read: out.read, unhappy: out.unhappy, veryHappy: out.veryHappy, told: out.told }); }
  catch (e) { logger.error('chatMood failed', { message: e.message }); }
});
// 7:05 every morning: a late make-up request no director answered overnight goes to Admin (owners, Dec 20, 2026)
exports.makeupOvernight = onSchedule({ schedule: '5 7 * * *', timeZone: CAL.TZ, region: REGION, retryCount: 1, timeoutSeconds: 120, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const out = await require('./lib/makeupreq').overnight(DB.get(), mkrDeps(DB.get())); logger.info('makeupOvernight', out); }
  catch (e) { logger.error('makeupOvernight failed', { message: e.message }); }
});
// Friday late morning: each coach hears on Slack which families still have not heard from them this week; the coaches' channel gets the roll-up
exports.contactNudge = onSchedule({ schedule: '31 11 * * 5', timeZone: CAL.TZ, region: REGION, retryCount: 1, timeoutSeconds: 120, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const out = await CONTACTS.nudge(DB.get()); logger.info('contactNudge', out); }
  catch (e) { logger.error('contactNudge failed', { message: e.message }); }
});
exports.lessonReminders = onSchedule({ schedule: '*/15 * * * *', timeZone: CAL.TZ, region: REGION, retryCount: 1, timeoutSeconds: 120, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const out = await LESSONS.remind(DB.get(), Date.now(), (l) => logger.info('reminder: ' + l)); if (out.sent || out.errors.length) logger.info('lessonReminders', out); }
  catch (e) { logger.error('lessonReminders failed', { message: e.message }); }
  // privates booked by a family and not yet marked Received by the coach (Nov 19, 2026): the coach again, then the coach's director
  try { const n = await SCHED.rentSweep(DB.get()); if (n) logger.info('courts freed, never paid: ' + n); } catch (e) { logger.error('rentSweep failed', { message: e.message }); }
  try { const db = DB.get(); const out = await COACHCAL.chase(db, Date.now(), { tellCoach: (name, text) => LESSONS.tellCoach(db, name, text),
      tellDirectors: async (emails, text) => { if (!emails.length) { await NOTIFY.slack(db, 'desk', '*Private* — not marked received', [text]); return; } for (const e of emails) { try { await TEAM.direct(db, e, text); } catch (err) { /* next */ } } try { await PUSH.send(db, emails, { title: 'Private not marked received', body: text, url: '/portal#/calendar', tag: 'private-chase' }); } catch (err) { /* no phone on */ } } }, (l) => logger.info('private chase: ' + l));
    if (out.coach || out.director) logger.info('privateChase', out); }
  catch (e) { logger.error('privateChase failed', { message: e.message }); }
});
/* Every 5 minutes in the training day (R-016, Dec 17, 2026): a roster not marked 20 minutes after the start. The coaches of the session
   are reminded once (Team message, Slack or text, the same way as a private) and their phone buzzes. Admin gets one summary at 8:00 PM. */
exports.rosterAlerts = onSchedule({ schedule: '*/5 6-21 * * *', timeZone: CAL.TZ, region: REGION, retryCount: 0, timeoutSeconds: 120, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const db = DB.get(); const out = await ATTEND.sweep(db, Date.now(), {
      tellCoach: async (name, text) => { const h = await LESSONS.tellCoach(db, name, text); try { const em = await ATTEND.staffEmailFor(db, name); if (em) await PUSH.send(db, [em], { title: 'Attendance not marked', body: text, url: '/portal#/calendar', tag: 'roster-alert' }); } catch (e) { /* no phone on */ } return h; },
      tellDesk: async () => {} });
    /* 8:00 PM, once: the sessions still not marked, in one message for Admin */
    const end = await ATTEND.dayEnd(db, Date.now(), { tellDesk: (lines) => NOTIFY.slack(db, 'desk', '*Attendance* — not marked today', lines, { team: 'attendance' }) });
    if (end.sent) logger.info('rosterDayEnd', { date: end.date, sessions: end.sessions.length });
    /* R-027: ten minutes after a coach change that still stands, the family is told once (only when an owner has switched it on) */
    try { const cc = await require('./lib/coachchange').sweep(db, Date.now(), { tellFamily: async (email, m) => { try { await PUSH.send(db, [email], m.push); } catch (e) { /* no phone on */ } try { await NOTICES.personal(db, email, m.push); } catch (e) { /* the bell misses one line */ } await MAIL.send(db, { to: email, subject: m.subject, text: m.text }); } }); if (cc.told) logger.info('coach change told', { families: cc.told }); } catch (e) { logger.error('coach change sweep failed', { message: e.message }); }
    /* R-025, 9:00 AM once a day: new players with no coach for 48 hours, in one message for Admin */
    try { const un = await require('./lib/unassigned').sweep(db, Date.now(), { tellDesk: (lines) => NOTIFY.slack(db, 'desk', '*No coach after 48 hours* — give them one on the Coach Board', lines) }); if (un.sent) logger.info('coachless', { date: un.date, players: un.players.length }); } catch (e) { logger.error('coachless failed', { message: e.message }); }
    if (out.alerted.length) logger.info('rosterAlerts', { date: out.date, sessions: out.alerted.map((a) => a.session + ' ' + a.from), told: out.alerted.reduce((n, a) => n + a.told.length, 0) }); }
  catch (e) { logger.error('rosterAlerts failed', { message: e.message }); }
});
/* Every night at 2:10 (Nov 20, 2026): the academy's courts for the next seven days, when an owner has switched the nightly plan on. */
exports.courtPlanNightly = onSchedule({ schedule: '10 2 * * *', timeZone: CAL.TZ, region: REGION, retryCount: 1, timeoutSeconds: 300, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const out = await SCHED.nightly(DB.get(), (l) => logger.info(l)); if (out.ran) logger.info('courtPlanNightly', out); }
  catch (e) { logger.error('courtPlanNightly failed', { message: e.message }); }
});
/* Monday 8:10 (Nov 22, 2026): one line to the owners about what families asked the assistants last week. The review itself is on the Dashboard. */
exports.aiWeeklyReview = onSchedule({ schedule: '10 8 * * 1', timeZone: CAL.TZ, region: REGION, retryCount: 1, timeoutSeconds: 120, memory: '256MiB' }, async () => {
  try { await PRICEEDIT.load(DB.get()); } catch (e) { /* the catalog's own prices stand */ }
  try { const db = DB.get(); const r = await BRAIN.review(db); if (!r.total && !r.unansweredAll) return; const text = BRAIN.headline(r); const emails = await ownerEmails(db);
    for (const e of emails) { try { await TEAM.direct(db, e, text); } catch (err) { /* next */ } }
    try { if (emails.length) await PUSH.send(db, emails, { title: 'AI weekly review', body: text.slice(0, 180), url: '/#ai-review', tag: 'ai-review' }); } catch (err) { /* no phone on */ }
    logger.info('aiWeeklyReview', { total: r.total, toAdmin: r.toAdmin, open: r.unansweredAll, told: emails.length }); }
  catch (e) { logger.error('aiWeeklyReview failed', { message: e.message }); }
});
