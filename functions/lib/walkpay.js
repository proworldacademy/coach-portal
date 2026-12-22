/* The walk-in payment link (App Testing row 332, owners' Wave 1 list, Dec 19, 2026).

   A coach adds an unbooked player or a guest as a drop-in. Until now the walk-in only waited on the Admin page. From here:
     - the walk-in gets the card status of the family ("on_file", "none", or "unknown" when no e-mail is known), so Admin can show
       "no card on file" on Today's exceptions and on To charge;
     - when no card is on file, a payment link is made for the drop-in of that program and sent to the parent by e-mail at once.
       A text goes only to a family that opted in to texts (the texting rule, Oct 24). A guest has no consent on file: e-mail only.
     - the link never goes stale: it opens a fresh Stripe Checkout each time it is tapped, under the family's own Stripe customer
       when the e-mail is known, and the card is saved for later (the same as every other one-time payment here);
     - once paid, the walk-in reads "billed", so nobody charges it a second time.

   Nothing is charged by this file. The family pays on Stripe's page, or Admin charges the drop-in as before. */
'use strict';
const crypto = require('crypto');
const S = require('./stripe'); const CAT = require('./catalog');
const SITE = 'https://proworld-coach-portal.web.app';
const PHONE = '(561) 403-0008';
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const first = (s) => String(s || '').trim().split(/\s+/)[0] || 'your player';
const money = (n) => '$' + (Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '');
const AUTO = require('../billing-rules.json').walkins || {};
const isTest = (e) => /^testfamily(\+[^@]*)?@proworldacademy\.com$/i.test(String(e || ''));   // the App Testing family: charged the small test amount, never the real price
const dayWords = (d) => { try { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (e) { return d; } };
const okMail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || ''));

/* The drop-in of a program: by the player's own program, or by the name of the session the coach added the guest to. */
function dropinOf(programId, label) {
  let p = programId ? CAT.program(programId) : null;
  if (!p || !p.dropin) { const l = norm(label); p = l ? CAT.PROGRAMS.find((x) => x.dropin && x.id !== 'tester' && (norm(x.short) === l || norm(x.label) === l || l.includes(norm(x.short)))) || null : null; }
  if (!p || !p.dropin || !(p.dropin.price > 0)) return null;
  return { program: p.id, programName: p.short, lookup: p.dropin.lookup, price: p.dropin.price, label: p.dropin.label };
}
const linkOf = (wid, token) => `${SITE}/api/pay/walkin?w=${encodeURIComponent(wid)}&k=${token}`;
/* what leaves this file about a walk-in's payment: never a phone or an e-mail */
function shape(wid, w) {
  const pay = (w && w.pay) || null;
  return { id: wid, name: (w && w.name) || '', status: (w && w.status) || '', card: (w && w.card) || '', cardWords: w && w.card === 'none' ? 'No card on file' : w && w.card === 'on_file' ? 'Card on file' : 'Card not known (no e-mail on file)',
    amount: pay && pay.amount != null ? pay.amount : null, due: pay && pay.due != null ? pay.due : (pay && pay.amount != null ? pay.amount : null), item: pay ? pay.label : '', link: pay && pay.token && w.status !== 'billed' ? linkOf(wid, pay.token) : '', inApp: !!(w && w.inApp), sent: pay ? pay.sent || [] : [], sentAt: pay ? pay.sentAt || null : null, paid: !!(pay && pay.state === 'paid'), why: pay ? pay.why || '' : '' };
}

/* deps: contact(w) → { email, phone, name, optIn, program } · card(email) → card or null · mail({to,subject,text}) · text(to, body) */
async function prepare(db, wid, deps, opts) {
  opts = opts || {}; const ref = db.doc('coachWalkins/' + wid); const snap = await ref.get(); if (!snap.exists) throw S.err(404, 'walkin', 'That walk-in is not there any more.');
  const w = snap.data() || {}; if (w.billing !== 'dropin') return Object.assign(shape(wid, w), { skipped: 'not a drop-in' });
  if (w.status === 'billed') return shape(wid, w);
  let c = {}; try { c = (await deps.contact(w)) || {}; } catch (e) { c = {}; }
  const email = okMail(c.email) ? String(c.email).trim().toLowerCase() : (okMail(w.email) ? String(w.email).trim().toLowerCase() : '');
  let card = 'unknown'; if (email) { try { card = (await deps.card(email)) ? 'on_file' : 'none'; } catch (e) { card = 'unknown'; } }
  const d = dropinOf(c.program, w.session);
  /* Only a family that is billed in the app (the owners' switch in Admin, per family or per program; off by default, the same rule a
     private lesson follows) gets the link, the heads-up and the evening charge. Until its switch is on, a family is still billed in
     Play by Point: nothing is sent and nothing is charged here, and Admin bills the drop-in by hand, as today. */
  let inApp = false; if (email && deps.inApp) { try { inApp = (await deps.inApp(email, w)) === true; } catch (e) { inApp = false; } }
  if (email && !inApp) { const pay0 = Object.assign({}, w.pay || {}, d ? { amount: d.price, label: d.label, lookup: d.lookup, program: d.program, programName: d.programName } : {}, { state: (w.pay || {}).state || 'open', sent: (w.pay || {}).sent || [], why: 'This family is not billed in the app yet. Admin bills it.' });
    await ref.set({ card, cardAt: Date.now(), inApp: false, pay: pay0 }, { merge: true }); return shape(wid, Object.assign({}, w, { card, pay: pay0 })); }
  const old = w.pay || {}; const token = old.token || crypto.randomBytes(18).toString('hex');
  const pay = Object.assign({}, old, { token, state: old.state || 'open' }, d ? { amount: d.price, label: d.label, lookup: d.lookup, program: d.program, programName: d.programName, why: '' } : { why: 'No drop-in price for this session. Admin charges it.' });
  if (d) pay.due = isTest(email) ? AUTO.test_charge_usd || 1 : d.price;   // what the card is charged this evening: the same amount the parent's heads-up names (the Admin page shows it too)
  const sent = Array.isArray(old.sent) ? old.sent.slice() : [];
  const wanted = d && card !== 'on_file' && (opts.again === true || !sent.length);
  if (wanted) {
    const url = linkOf(wid, token); const kid = first(w.name);
    if (email && deps.mail) {
      try {
        await deps.mail({ to: email, subject: `ProWorld: ${kid}'s session today`,
          text: `Hello${c.name ? ' ' + first(c.name) : ''},\n\n${kid} trained with us today (${d.programName}, ${w.from || ''}${w.to ? ' to ' + w.to : ''}). It was a drop-in session: ${money(d.price)}.\n\nPay here in one tap. Your card is saved, so next time is faster:\n${url}\n\nQuestions? Reply to this e-mail or call Admin at ${PHONE}.\n\nProWorld Academy\nIndividually built. Fully connected.` });
        if (!sent.includes('email')) sent.push('email');
      } catch (e) { pay.mailError = String((e && e.message) || e).slice(0, 160); }
    }
    if (c.optIn === true && c.phone && deps.text) {
      try { const ok = await deps.text(c.phone, `ProWorld Academy: ${kid} trained with us today (drop-in, ${money(d.price)}). Pay here: ${url}  Reply STOP to opt out.`); if (ok && !sent.includes('text')) sent.push('text'); } catch (e) { /* the e-mail is the one that counts */ }
    }
    if (sent.length) pay.sentAt = Date.now();
  }
  /* Card on file (owner, Dec 19, 2026): the card is charged this evening by itself, so the parent is told now, while a mistake can still be undone. */
  if (d && card === 'on_file' && AUTO.auto_charge === true && w.swap !== true && !sent.includes('notice')) {
    const kid = first(w.name); const amt = isTest(email) ? AUTO.test_charge_usd || 1 : d.price;
    /* Admin can post yesterday's list today (App Testing, Dec 19): the parent is told which day it was, not "today" */
    const todayET = opts.today || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()); const isToday = !w.date || w.date === todayET;
    const line = `${kid} was added to ${isToday ? "today's" : 'the ' + dayWords(w.date)} ${d.programName} session${w.from ? ' (' + w.from + (w.to ? ' to ' + w.to : '') + ')' : ''} as a drop-in: ${money(amt)}. Your card on file is charged this evening (${dayWords(todayET)}).`;
    try { if (deps.mail) await deps.mail({ to: email, subject: `ProWorld: ${kid} joined a session${isToday ? ' today' : ''}`, text: `Hello${c.name ? ' ' + first(c.name) : ''},\n\n${line}\n\nA walk-in needs the OK of your child's coach or a director first. If this was not meant, tell Admin today at ${PHONE} and it is taken off before the charge.\n\nProWorld Academy\nIndividually built. Fully connected.` }); sent.push('notice'); pay.sentAt = Date.now(); } catch (e) { pay.mailError = String((e && e.message) || e).slice(0, 160); }
    try { if (deps.tell) await deps.tell(email, { title: `${kid} joined a session${isToday ? ' today' : ''}`, body: line, url: '/family#billing', tag: 'walkin' }); } catch (e) { /* the e-mail is the one that counts */ }
  }
  pay.sent = sent;
  await ref.set({ card, cardAt: Date.now(), inApp: !!email, pay }, { merge: true });
  return shape(wid, Object.assign({}, w, { card, pay }));
}

/* The parent tapped the link. makeSession({ customerEmail, name, lookup, meta, wid }) → { id, url } */
async function open(db, wid, token, deps) {
  const bad = () => S.err(404, 'link', 'This payment link is not valid. Call Admin at ' + PHONE + '.');
  if (!/^[A-Za-z0-9._-]{2,200}$/.test(String(wid || '')) || !/^[a-f0-9]{36}$/.test(String(token || ''))) throw bad();
  const ref = db.doc('coachWalkins/' + wid); const snap = await ref.get(); if (!snap.exists) throw bad();
  const w = snap.data() || {}; const pay = w.pay || {};
  if (!pay.token || pay.token.length !== token.length || !crypto.timingSafeEqual(Buffer.from(pay.token), Buffer.from(token))) throw bad();
  if (w.status === 'billed' || pay.state === 'paid') return { paid: true, name: w.name || '' };
  if (!pay.lookup) throw S.err(409, 'price', 'This session is charged by Admin. Call ' + PHONE + '.');
  let c = {}; try { c = (await deps.contact(w)) || {}; } catch (e) { c = {}; }
  const email = okMail(c.email) ? String(c.email).trim().toLowerCase() : (okMail(w.email) ? String(w.email).trim().toLowerCase() : '');
  const ses = await deps.makeSession({ email, parent: c.name || '', phone: c.phone || '', lookup: pay.lookup, wid,
    description: `${pay.label} · ${pay.programName || ''} · ${w.name || ''} · walk-in ${w.date || ''}`,
    meta: Object.assign({ kind: 'dropin', walkin: wid, player: w.name || '', items: pay.lookup, note: 'Walk-in ' + (w.date || ''), source: 'proworld-backend', by: 'walkin-link' }, require('./qb').forLines([CAT.oneTimeLines()[pay.lookup]], { when: w.date, child: w.name })) });
  await ref.set({ pay: Object.assign({}, pay, { session: ses.id, openedAt: Date.now() }) }, { merge: true });
  return { url: ses.url };
}

/* Stripe sent the parent back, or Admin looks: a paid Checkout closes the walk-in. session = { id, payment_status, payment_intent, metadata } */
async function settle(db, session) {
  const wid = session && session.metadata && session.metadata.walkin; if (!wid) return { ok: false };
  const ref = db.doc('coachWalkins/' + wid); const snap = await ref.get(); if (!snap.exists) return { ok: false };
  const w = snap.data() || {}; if (session.payment_status !== 'paid') return { ok: true, paid: false, name: w.name || '' };
  if (w.status !== 'billed') await ref.set({ status: 'billed', billedBy: 'payment link', billedAt: Date.now(), card: 'on_file', pay: Object.assign({}, w.pay || {}, { state: 'paid', session: session.id, intent: S.customerId(session.payment_intent) || '', paidAt: Date.now() }) }, { merge: true });
  return { ok: true, paid: true, name: w.name || '' };
}

/* Admin: one walk-in's payment line; `again` sends the link once more. `paidCheck(sessionId)` lets a payment made without the
   thank-you page (the parent closed the tab) still close the walk-in. */
async function look(db, wid, deps, opts) {
  const ref = db.doc('coachWalkins/' + wid); const snap = await ref.get(); if (!snap.exists) throw S.err(404, 'walkin', 'That walk-in is not there any more.');
  const w = snap.data() || {};
  if (w.status !== 'billed' && w.pay && w.pay.session && deps.session) { try { const s = await deps.session(w.pay.session); if (s) await settle(db, s); } catch (e) { /* looked at again next time */ } }
  return prepare(db, wid, deps, opts);
}

/* The evening charge (owner, Dec 19, 2026: "if they're added, then they get auto charged that evening"). Every drop-in walk-in of
   today still waiting (and yesterday's, in case the evening run was missed) whose family has a card on file is charged the drop-in
   price, once (the payment carries the walk-in's own key, so a second run cannot charge it twice). The parent is told what, which
   day and how much. A walk-in the coach took off again is gone and is not charged. Not charged here: packs, free and try-out
   sessions (they are not drop-ins), a wrong-day player approved as a swap, a family with no card (they have the payment link).
   A declined card leaves the walk-in on Admin's To charge and the parent gets the payment link.
   deps.charge({ customer, pm, lookup, test, description, meta, email, key }) → { id, status, amount } */
async function chargeDue(db, deps, today, opts) {
  opts = opts || {}; const out = { looked: 0, charged: 0, cents: 0, failed: 0, skipped: 0, lines: [] };
  if (AUTO.auto_charge !== true && opts.force !== true) return Object.assign(out, { off: true });
  const y = new Date(today + 'T12:00:00Z'); y.setUTCDate(y.getUTCDate() - 1); const days = [y.toISOString().slice(0, 10), today];
  for (const day of days) {
    let docs = []; try { docs = (await db.collection('coachWalkins').where('date', '==', day).get()).docs; } catch (e) { docs = []; }
    for (const doc of docs) {
      const w = doc.data() || {}; const wid = doc.id; if (w.billing !== 'dropin' || w.status !== 'to_bill') continue; out.looked++;
      /* never without the heads-up: only a walk-in whose parent was told at the time ("charged this evening") is charged. A walk-in from before this rule, or one whose notice did not go out, stays on Admin's To charge. */
      const pay = w.pay || {}; if (w.swap === true || pay.state === 'paid' || ((pay.auto || {}).tried || 0) >= 2 || !(pay.sent || []).includes('notice')) { out.skipped++; continue; }
      let c = {}; try { c = (await deps.contact(w)) || {}; } catch (e) { c = {}; }
      const email = okMail(c.email) ? String(c.email).trim().toLowerCase() : ''; const d = dropinOf(c.program, w.session);
      if (!email || !d) { out.skipped++; continue; }
      let inApp = false; try { inApp = deps.inApp ? (await deps.inApp(email, w)) === true : false; } catch (e) { inApp = false; }
      if (!inApp) { out.skipped++; continue; }                     // the switch was turned off since the heads-up: Admin bills it
      let card = null; try { card = await deps.card(email); } catch (e) { card = null; }
      if (!card || !card.pm || !card.customer) { out.skipped++; continue; }
      const kid = first(w.name); const test = isTest(email); const ref = db.doc('coachWalkins/' + wid);
      try {
        const pi = await deps.charge({ customer: card.customer, pm: card.pm, lookup: d.lookup, test, testCents: Math.round((AUTO.test_charge_usd || 1) * 100), email, key: 'walkin_' + wid,
          description: `${d.label} · ${d.programName} · ${w.name || ''} · walk-in ${w.date || ''}`, meta: { ...require('./qb').forLines([CAT.oneTimeLines()[d.lookup]], { when: w.date, child: w.name }), kind: 'dropin', walkin: wid, player: w.name || '', items: d.lookup, note: 'Walk-in ' + (w.date || ''), source: 'proworld-backend', by: 'walkin-auto', paid_with: 'card-on-file' } });
        if (!pi || pi.status !== 'succeeded') throw new Error('The bank wants to confirm the card.');
        await ref.set({ status: 'billed', billedBy: 'auto charge', billedAt: Date.now(), card: 'on_file', pay: Object.assign({}, pay, { state: 'paid', intent: pi.id, paidCents: pi.amount, paidAt: Date.now(), amount: d.price, label: d.label, lookup: d.lookup, program: d.program, programName: d.programName }) }, { merge: true });
        out.charged++; out.cents += pi.amount || 0; out.lines.push(`${kid}: ${money((pi.amount || 0) / 100)} charged`);
        const line = `${money((pi.amount || 0) / 100)} was charged to your ${card.brand || 'card'} ending ${card.last4 || ''} for ${kid}'s drop-in session on ${dayWords(w.date)} (${d.programName}).`;
        try { if (deps.mail) await deps.mail({ to: email, subject: `ProWorld: drop-in session charged, ${money((pi.amount || 0) / 100)}`, text: `Hello${c.name ? ' ' + first(c.name) : ''},\n\n${line}\n\nIt is in Billing in your account. Questions? Reply to this e-mail or call Admin at ${PHONE}.\n\nProWorld Academy\nIndividually built. Fully connected.` }); } catch (e) { /* the bell still says it */ }
        try { if (deps.tell) await deps.tell(email, { title: 'Drop-in session charged', body: line, url: '/family#billing', tag: 'walkin' }); } catch (e) { /* the e-mail says it */ }
      } catch (e) {
        const tried = ((pay.auto || {}).tried || 0) + 1; out.failed++; out.lines.push(`${kid}: card not charged (${String((e && e.message) || e).slice(0, 80)})`);
        await ref.set({ pay: Object.assign({}, pay, { auto: { tried, error: String((e && e.message) || e).slice(0, 160), at: Date.now() } }) }, { merge: true });
        if (tried === 1) { try { await prepareLink(db, wid, deps); } catch (x) { /* Admin sees it on To charge */ } }
      }
    }
  }
  if ((out.charged || out.failed) && deps.tellDesk) { try { await deps.tellDesk(out.lines); } catch (e) { /* the list is in Admin */ } }
  return out;
}
/* the card did not go through: the parent gets the payment link once */
async function prepareLink(db, wid, deps) {
  return prepare(db, wid, Object.assign({}, deps, { card: async () => null, tell: null }), { again: true });
}

/* A plain page for the two moments the parent sees this server and not Stripe. */
function page(title, line) {
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ProWorld Academy</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fff;color:#0A0A0A;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:420px;padding:32px 24px;text-align:center}h1{font-size:26px;margin:0 0 10px;text-transform:uppercase;font-style:italic;letter-spacing:.01em}p{margin:0 0 18px;color:#444}a{display:inline-block;padding:13px 22px;border-radius:999px;background:linear-gradient(90deg,#F59AC9,#F6BE7C);color:#0A0A0A;font-weight:700;text-decoration:none}small{display:block;margin-top:22px;color:#777}</style></head><body><main><h1>${esc(title)}</h1><p>${esc(line)}</p><a href="${SITE}/family">Open the ProWorld app</a><small>ProWorld Academy · ${PHONE}</small></main></body></html>`;
}

module.exports = { prepare, open, settle, look, chargeDue, dropinOf, linkOf, shape, page, AUTO, isTest };
