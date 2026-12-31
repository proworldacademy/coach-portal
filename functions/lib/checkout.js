/* Enrollment and purchases through Stripe Checkout.
   Monthly plan: the plan always bills on the 1st (06:00 Delray Beach time) and Stripe never prorates it. The remaining training days of
   the start month are charged at checkout as a one-time payment computed by the academy's own rule — a plain payment-mode Checkout
   that also saves the card. The moment that payment is confirmed (the thank-you page, or the nightly sweep if the page was never
   opened), the engine creates the monthly subscription on the saved card, anchored to the next 1st with no proration. No Stripe
   "trial" is involved, so families never see trial wording. Two cases skip the one-time payment and let Checkout create the
   subscription directly, anchored to a 1st: a start in a month that has not begun yet (the 1st itself, or any later day — that month is
   billed on its 1st, prorated by the credit job if the start is later than the month's first training day), and a start within two days
   of the next 1st (those one or two days are on the house). Everything else is a one-time payment. */
'use strict';
const CAL = require('./calendar');
const CAT = require('./catalog');
const S = require('./stripe');
const QB = require('./qb');
const ROSTER = require('./roster');
const SMS = require('./sms');

function sameSite(u) { try { const x = new URL(String(u || '')); return x.origin === new URL(SITE).origin ? x.href : ''; } catch (e) { return ''; } }   // a "Back" link only to our own site (Oct 24 audit)
const SITE = 'https://proworld-coach-portal.web.app';
const DOWS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MIN_CHARGE_CENTS = 50;                       // Stripe refuses a card payment under 50 cents: a start month that small is on the house
const MIN_CHARGE_LEAD = 49 * 3600;                   // closer than ~2 days to the 1st, the start month is on the house (no separate payment)
const money = (c) => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });

/* the version of /enroll/agreement the family accepted; it goes with the payment (Dec 30, 2026: photos and videos are part of it) */
const TERMS = '2026-12-30';
/* the page says which text it showed; a page left open from before showed the older one */
const termsOf = (body) => (body && body.terms === TERMS ? TERMS : '2026-10-18');
function validatePeople(body) {
  const pl = body.player || {}, pa = body.parent || {};
  const player = { first: S.clean(pl.first, 60), last: S.clean(pl.last, 60), dob: /^\d{4}-\d{2}-\d{2}$/.test(pl.dob || '') ? pl.dob : '' };
  const parent = { name: S.clean(pa.name, 100), email: S.clean(pa.email, 120).toLowerCase(), phone: S.clean(pa.phone, 30), by: S.clean(body.by || 'enroll', 40) };
  if (!player.first || !player.last) throw S.err(400, 'player', 'Player first and last name are required.');
  if (!parent.name) throw S.err(400, 'parent', 'The parent or guardian name is required.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(parent.email)) throw S.err(400, 'email', 'A valid email is required.');
  if (parent.phone.replace(/\D/g, '').length < 10) throw S.err(400, 'phone', 'A mobile number is required.');
  if (body.agree !== true) throw S.err(400, 'agree', 'The enrollment agreement must be accepted.');
  return { player, parent, playerName: player.first + ' ' + player.last };
}

/* The quote the page shows before the card: what is due today and what follows. `mode` is how the subscription reaches its first 1st:
   'charge' — the start month's training days are paid now (one-time payment, card saved); the plan is created right after, anchored to the next 1st
   'anchor' — nothing is due today; Checkout creates the plan anchored to the 1st given as `anchor` (a start on the 1st, or within two days of it). */
function monthlyQuote(programId, planId, start, today, now) {
  const prog = CAT.program(programId), plan = CAT.plan(programId, planId);
  if (!prog || !plan) throw S.err(400, 'unknown_plan', 'Unknown program or plan.');
  today = today || CAL.todayET();                                                   // a start date is never earlier than today: nobody is billed for days already gone
  now = now || Math.floor(CLOCK() / 1000);
  if (plan.every) return cycleQuote(prog, plan, today);
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(start || '') && start >= today ? start : today;
  const q = CAL.firstMonthQuote(plan.monthly * 100, startDate);
  if (!q.ok) throw S.err(400, 'no_training_days', q.reason);
  const sp = CAL.parts(q.start);
  let mode, lines, dueCents, anchor, anchorUnix, next;
  if (q.monthFirstUnix > now + 3600) {
    // The start month has not begun (a start on the 1st, or any day of a month still ahead): nothing today — that month is billed on its own 1st
    // like every other month, and the credit job prorates that invoice (a later start day, a school break) before it is created.
    mode = 'anchor'; anchor = q.monthFirst; anchorUnix = q.monthFirstUnix; dueCents = 0;
    next = { date: q.monthFirst, cents: q.cents, note: q.note, label: CAL.MONTHS[sp.m] + ' 1' };
    lines = [{ label: `Nothing due today — ${q.label} is charged on ${next.label}`, cents: 0 }];
  } else if (q.anchorUnix - now >= MIN_CHARGE_LEAD && q.cents >= MIN_CHARGE_CENTS) {
    mode = 'charge'; anchor = q.anchor; anchorUnix = q.anchorUnix; dueCents = q.cents; next = q.next;
    lines = [{ label: q.label, cents: q.cents }];
  } else {
    // The 1st is less than two days away: the day or two of training before it is on the house; the plan simply starts on the 1st.
    // The same when the start month comes to less than 50 cents (only the $1 staff test plan can): Stripe cannot charge it.
    mode = 'anchor'; anchor = q.anchor; anchorUnix = q.anchorUnix; dueCents = 0; next = q.next;
    lines = [{ label: `${CAL.MONTHS[sp.m]} ${sp.d}–${CAL.daysInMonth(sp.y, sp.m)}: on us — nothing due today`, cents: 0 }];
  }
  /* The staff test's monthly plan charges its full price today (Dec 17, 2026, Lorenzo: "see billing work today, not on Jan 1"): $1 now when the
     start is this month, then $1 on every 1st. Real programs keep their start-month maths. */
  if (prog.id === 'tester' && q.start.slice(0, 7) === today.slice(0, 7) && !(q.monthFirstUnix > now + 3600)) {
    mode = 'charge'; anchor = q.anchor; anchorUnix = q.anchorUnix; next = q.next; dueCents = plan.monthly * 100;
    lines = [{ label: `First charge today (staff test): ${money(dueCents)}`, cents: dueCents }];
  }
  const an = CAL.parts(anchor);
  const first = dueCents > 0 ? 'Then' : 'First charge:';
  const then = (next.cents === 0
    ? `No charge on ${next.label} (${CAL.breaksIn(an.y, an.m).filter((b) => b.billing === 'not charged').map((b) => b.label.toLowerCase()).join(', ')}).`
    : `${first} ${money(next.cents)} on ${next.label}${next.note && mode !== 'anchor' ? ' (' + next.note + ')' : ''},`)
    + ` and ${money(plan.monthly * 100)} on the 1st of every month after. Cancel from your account any time before the 1st.`;
  /* F-132 (Dec 21, 2026): a start day inside a school break moves to the first day after it; say so, so "$0 due today" is not a riddle */
  const brk = q.start > startDate ? (CAL.RULES.breaks || []).find((b) => startDate >= b.from && startDate <= b.to) : null;
  const dayOf = (iso) => { const x = CAL.parts(iso); return CAL.MONTHS[x.m] + ' ' + x.d; };
  const why = brk ? `${dayOf(brk.from)} to ${dayOf(brk.to)} is the ${brk.label}, with no sessions: the first day is ${dayOf(q.start)}${dueCents === 0 ? ', and nothing is due today' : ''}. ` : '';
  return { program: prog, plan, start: q.start, startLabel: 'Starts ' + CAL.MONTHS[sp.m] + ' ' + sp.d, lines, dueCents, then: why + then, mode, anchor, anchorUnix, next };
}
/* A plan with its own cycle (the staff test, every 3 days): the first cycle is charged today and the plan renews from now — no 1st, no
   proration, no start-month payment. `mode` 'cycle': Checkout creates the subscription itself with no anchor. */
const DAYS_PER = { day: 1, week: 7, month: 30, year: 365 };
function cycleQuote(prog, plan, today) {
  const cents = plan.monthly * 100; const c = CAT.cycleOf(plan);
  const nextDate = CAL.addDays(today, (DAYS_PER[c.interval] || 1) * c.count);
  const sp = CAL.parts(today), np = CAL.parts(nextDate);
  const first = `First ${c.count > 1 ? c.count + ' ' : ''}${c.interval}${c.count > 1 ? 's' : ''} — charged today`;
  return { program: prog, plan, start: today, startLabel: 'Starts ' + CAL.MONTHS[sp.m] + ' ' + sp.d, lines: [{ label: first, cents }], dueCents: cents,
    then: `Then ${money(cents)} ${CAT.cycleWord(plan)} on the same card, automatically, until you cancel from your account.`,
    mode: 'cycle', anchor: null, anchorUnix: null, next: { date: nextDate, cents, note: '', label: CAL.MONTHS[np.m] + ' ' + np.d } };
}

/* The sibling discount (plan R-094 — the owners, Dec 16, 2026): the monthly plan of the second and later child on the same
   account costs 10% less, every month, as a named line on the invoice. "Second" is by order of enrollment: a family that already
   has a running monthly plan for another child gets the discount on the plan it adds. The percentage lives in
   backend/billing-rules.json under "sibling" and an owner can change it in Admin (settings/billing.siblingPercent); 0 turns it off.
   In Stripe it is one coupon per percentage (sibling_10), made the first time it is needed and never changed after. */
const SIBLING = Object.assign({ percent: 0, name: 'Sibling discount' }, (CAL.RULES && CAL.RULES.sibling) || {});
const RUNNING = ['active', 'trialing', 'past_due'];
function siblingPercent(opts) { const v = opts && opts.siblingPercent; const n = Number(v === undefined || v === null || v === '' ? SIBLING.percent : v); return Number.isFinite(n) && n > 0 && n < 100 ? Math.round(n * 100) / 100 : 0; }
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
async function hasSibling(stripe, customerId, playerName) {
  let subs = [];
  try { const r = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 }); subs = r.data || []; } catch (e) { subs = []; }
  return subs.some((x) => RUNNING.includes(x.status) && x.metadata && x.metadata.kind === 'program' && x.metadata.player && !sameName(x.metadata.player, playerName));
}
async function siblingCoupon(stripe, pct) {
  const id = 'sibling_' + String(pct).replace('.', '_');
  try { const c = await stripe.coupons.retrieve(id); if (c && c.valid !== false) return id; } catch (e) { /* not made yet */ }
  await stripe.coupons.create({ id, percent_off: pct, duration: 'forever', name: `${SIBLING.name} ${pct}%`, metadata: { kind: 'sibling', source: 'proworld-backend' } });
  return id;
}
/* The card on file at enrollment (F-100 step 2, F-21, F-30; Dec 16, 2026). The payment page is asked to show the family's saved cards, so a
   returning parent picks the card on file instead of typing it again. Stripe by default shows only cards the client ticked "save" for; the
   academy's cards were saved by the payment itself, so every saved card is asked for. If Stripe refuses the option, the page opens as before. */
const SAVED_CARDS = { allow_redisplay_filters: ['always', 'limited', 'unspecified'] };
async function openCheckout(stripe, params, opts) {
  try { return await stripe.checkout.sessions.create(Object.assign({ saved_payment_method_options: SAVED_CARDS }, params), opts); }
  catch (e) {
    const about = String((e && e.param) || '') + ' ' + String((e && e.message) || '');
    if (!/saved_payment_method_options|allow_redisplay/.test(about)) throw e;
    return stripe.checkout.sessions.create(params, opts);
  }
}
async function monthlyPrep(stripe, body, opts) {
  const { player, parent, playerName } = validatePeople(body);
  if (body.authorize !== true) throw S.err(400, 'authorize', 'The monthly charge must be authorized.');
  const { prog, plan, price } = await S.monthlyPlanPrice(stripe, body.program, body.plan);
  const days = Array.isArray(body.days) ? body.days.filter((d) => prog.days.includes(d)) : [];
  if (prog.plans.length && plan.days < prog.days.length && days.length !== plan.days) throw S.err(400, 'days', `Pick ${plan.days} training day${plan.days > 1 ? 's' : ''}.`);
  const sched = plan.days >= prog.days.length ? prog.days : days.sort((a, b) => DOWS.indexOf(a) - DOWS.indexOf(b));
  const q = monthlyQuote(prog.id, plan.id, body.start, body._today, body._now);
  const customer = await S.findOrCreateCustomer(stripe, parent);
  const pct = siblingPercent(opts); let sib = pct && await hasSibling(stripe, customer.id, playerName) ? pct : 0;
  /* If Stripe will not give the coupon (the key lacks the permission), the family is not stopped: it enrolls at the full price and the
     plan is flagged, so Admin gives the discount by hand. Owners see the refusal in Admin, Sibling discount. */
  let coupon = '', sibMissed = '';
  if (sib) { try { coupon = await siblingCoupon(stripe, sib); } catch (e) { if (e && e.status) throw e; sibMissed = `sibling discount ${sib}% was not applied (Stripe refused the coupon): give it by hand`; } }
  if (sibMissed) sib = 0;
  const sibLabel = sib ? `${SIBLING.name} ${sib}%` : '';
  const sibOff = (cents) => (sib ? Math.round(cents * (100 - sib) / 100) : cents);
  /* A promo code on a monthly plan (owner, Dec 19, 2026: "we can just create codes on the go": an ongoing discount for a player
     they want, or a code for one time). Each code says how long it lasts: 'once' = the first payment only, 'always' = every charge
     of this plan. It comes off after the sibling discount. */
  const promo = await promoMonthly(body, opts);
  const promoCut = (cents) => (!promo ? cents : promo.kind === 'percent' ? Math.round(cents * (100 - promo.value) / 100) : Math.max(0, cents - Math.round(promo.value * 100)));
  const off = (cents) => promoCut(sibOff(cents));
  const firstIsToday = q.mode === 'charge';      // the start month is the first payment: a 'once' code is used up on it
  // A start month the sibling discount brings under 50 cents is on the house too (Stripe cannot charge it).
  if (q.mode === 'charge' && off(q.dueCents) < MIN_CHARGE_CENTS) { q.mode = 'anchor'; q.dueCents = 0; q.then = q.then.replace(/^Then /, 'First charge: '); q.lines = [{ label: `${q.startLabel.replace('Starts ', '')} to the end of the month: on us — nothing due today`, cents: 0 }]; }
  const meta = { kind: 'program', program: prog.id, program_name: prog.name, plan: plan.id, plan_label: plan.label, days: sched.join(','), player: playerName, player_dob: player.dob, parent: parent.name, parent_phone: parent.phone, terms: termsOf(body), sms_opt_in: body.smsOptIn === true ? 'yes' : 'no', start: q.start, anchor: q.anchorUnix ? String(q.anchorUnix) : '', qbo_class: prog.qbo, source: 'proworld-backend', by: parent.by };
  Object.assign(meta, QB.forPlan(prog, plan, { start: q.start, child: playerName }));   // F-162: the QuickBooks fields, on the session, the subscription, the invoice and the payment
  if (sizeOf(body)) meta.size = sizeOf(body);
  if (sib) { meta.sibling = String(sib); meta.coupon = coupon; }
  let promoCoupon = '';
  if (promo && (promo.lasts === 'always' || !firstIsToday)) { try { promoCoupon = await promoPlanCoupon(stripe, promo); } catch (e) { throw S.err(409, 'promo', 'The code could not be applied right now. Nothing was charged. Ask Admin.'); } }
  if (promo) { meta.promo = promo.code; meta.promo_lasts = promo.lasts; if (promoCoupon) meta.promo_coupon = promoCoupon; }
  const planDisc = [sib ? { coupon } : null, promoCoupon ? { coupon: promoCoupon } : null].filter(Boolean);
  const promoLabel = promo ? `Promo code ${promo.code}: ${promo.words}, ${promo.lasts === 'always' ? 'on every charge of this plan' : 'on the first payment only'}` : '';
  if (sibMissed) meta.needs_review = sibMissed;
  const description = `${prog.short} · ${plan.label}${sched.length && plan.days < prog.days.length ? ' · ' + sched.join('/') : ''} · ${playerName}`;
  const rules = CAL.RULES.late_policy;
  const late = q.mode === 'cycle' ? '' : ' If a payment does not go through, we contact you.';   // owners, Dec 18, 2026: no late fee, no automatic pause or release
  const submit = `${q.dueCents > 0 ? 'Due today: ' + q.lines[0].label : q.lines[0].label}. ${q.then}${sib ? ` ${sibLabel}: every charge of this plan is ${sib}% lower than the price shown.` : ''}${promo ? ` ${promoLabel}.` : ''}${late}`.slice(0, 1190);
  return { parent, playerName, prog, plan, price, q, customer, sib, coupon, sibLabel, off, sibOff, promo, promoLabel, planDisc, meta, description, submit };
}
async function createMonthlySession(stripe, body, opts) {
  const { playerName, prog, price, q, customer, sib, sibLabel, off, sibOff, promo, promoLabel, planDisc, meta, description, submit } = await monthlyPrep(stripe, body, opts);
  /* Stripe's payment page takes one discount. A plan that starts with nothing due today and has both the sibling discount and a code on the plan cannot be opened there. */
  if (q.mode !== 'charge' && planDisc.length > 1) throw S.err(409, 'promo', 'This code and the sibling discount cannot both go on the payment page. Pay with the card on file, or ask Admin to apply the code. Nothing was charged.');
  const common = {
    customer: customer.id,
    customer_update: { name: 'auto', address: 'auto' },
    payment_method_types: ['card'],
    billing_address_collection: 'auto',
    custom_text: { submit: { message: submit } },
    success_url: `${SITE}/enroll/done?s={CHECKOUT_SESSION_ID}`,
    cancel_url: sameSite(body.cancel_url) || `${SITE}/enroll?p=${prog.id}`
  };
  let session;
  /* The staff test program has no start-month product of its own: its start month is sold on the test product itself.
     A real program without one is still refused. */
  const firstProduct = prog.firstMonth || (prog.hidden ? prog.product : '');
  if (q.mode === 'charge') {
    if (!firstProduct) throw S.err(409, 'first_month_product', `${prog.name} has no start-month product in Stripe.`);
    // The start month is paid now; the card is saved; the plan is created the moment Stripe confirms the payment (ensureEnrollment).
    session = await openCheckout(stripe, Object.assign({
      mode: 'payment',
      line_items: [{ price_data: { currency: 'usd', product: firstProduct, unit_amount: off(q.dueCents) }, quantity: 1 }],
      payment_intent_data: { setup_future_usage: 'off_session', description: `${prog.short} · ${q.lines[0].label} · ${playerName}`.slice(0, 1000), metadata: meta },
      invoice_creation: { enabled: true, invoice_data: { description: `${description} — ${q.lines[0].label}${sib ? ' — ' + sibLabel + ' applied' : ''}${promo ? ' — ' + promoLabel : ''}`.slice(0, 1500), metadata: meta } },
      metadata: Object.assign({ price: price.id, description }, meta)
    }, common), { idempotencyKey: body.idempotency ? 'enroll_' + S.clean(body.idempotency, 60) : undefined });
  } else if (q.mode === 'cycle') {
    // The plan's own cycle (the staff test): Checkout creates the subscription now — the first cycle is charged today, the next one follows on its own.
    session = await openCheckout(stripe, Object.assign({
      mode: 'subscription',
      line_items: [{ price: price.id, quantity: 1 }],
      ...(planDisc.length ? { discounts: planDisc } : {}),
      subscription_data: { description, metadata: meta },
      metadata: Object.assign({ price: price.id, description }, meta)
    }, common), { idempotencyKey: body.idempotency ? 'enroll_' + S.clean(body.idempotency, 60) : undefined });
  } else {
    // Nothing today: Checkout creates the plan itself, anchored to the 1st, no proration (no one-time line, so Stripe allows it).
    session = await openCheckout(stripe, Object.assign({
      mode: 'subscription',
      line_items: [{ price: price.id, quantity: 1 }],
      ...(planDisc.length ? { discounts: planDisc } : {}),
      subscription_data: { billing_cycle_anchor: q.anchorUnix, proration_behavior: 'none', description, metadata: meta },
      metadata: Object.assign({ price: price.id, description }, meta)
    }, common), { idempotencyKey: body.idempotency ? 'enroll_' + S.clean(body.idempotency, 60) : undefined });
  }
  return { url: session.url, id: session.id, quote: Object.assign({ lines: q.lines, dueCents: off(q.dueCents), then: q.then, startLabel: q.startLabel, anchor: q.anchor, mode: q.mode }, sib ? { discount: { label: sibLabel, percent: sib, offCents: q.dueCents - sibOff(q.dueCents) } } : {}, promo ? { promo: { code: promo.code, words: promo.words, lasts: promo.lasts, offCents: sibOff(q.dueCents) - off(q.dueCents) } } : {}) };
}

/* Enrolling with the card on file, inside the app (Dec 17, 2026, brief c-1; F-100, F-21, F-30): a signed-in parent with a card on
   file pays in one tap, with no Stripe page and no retyping. The same quote, discount and plan as the Checkout path:
     start month due today  ->  the card is charged now, then the plan is created, anchored to the next 1st;
     nothing due today      ->  the plan is created, anchored to the 1st, on that card;
     a plan on its own cycle (the staff test) -> the plan is created and its first cycle charged now.
   A card the bank declines creates nothing. A bank that wants to check the card in person sends the parent to the payment page.
   `card` = { customer, pm, brand, last4 }, looked up for the signed-in e-mail by the caller; it must be the same Stripe customer. */
async function payMonthlyOnFile(stripe, body, opts, card) {
  if (!card || !card.pm || !card.customer) throw S.err(409, 'no_card', 'There is no card on file. Use the secure payment page.');
  if (body.authorize !== true) throw S.err(400, 'authorize', 'The monthly charge must be authorized.');
  const { parent, playerName, prog, plan, price, q, customer, sib, sibLabel, off, sibOff, promo, planDisc, meta, description } = await monthlyPrep(stripe, body, opts);
  if (customer.id !== card.customer) throw S.err(409, 'no_card', 'The card on file belongs to another account. Use the secure payment page.');
  /* One tap makes a plan, so a second tap, or the page opened again, must never make a second one (Dec 17, 2026): a child who already
     has a running plan in this program is refused before anything is charged. A canceled plan does not count: the child can come back. */
  let have = []; try { have = (await stripe.subscriptions.list({ customer: customer.id, status: 'all', limit: 100 })).data || []; } catch (e) { have = []; }
  if (have.some((x) => RUNNING.includes(x.status) && x.metadata && x.metadata.kind === 'program' && x.metadata.program === prog.id && sameName(x.metadata.player, playerName))) {
    throw S.err(409, 'already', `${String(playerName).split(' ')[0]} already has a running ${prog.short} plan. It is in Billing, in your account. Nothing was charged.`);
  }
  const idem = body.idempotency ? S.clean(body.idempotency, 60) : '';
  const declined = (e) => { const t = String((e && e.type) || ''); const c = String((e && e.code) || '');
    if (/card_error|StripeCardError/i.test(t) || /card_declined|expired_card|incorrect_cvc|insufficient_funds|authentication_required|payment_intent_authentication_failure|subscription_payment_intent_requires_action/.test(c)) {
      return S.err(402, /authentication|requires_action/.test(c) ? 'card_check' : 'declined', /authentication|requires_action/.test(c) ? 'Your bank wants to confirm this card. Use the secure payment page.' : 'Your card was declined. Try another card.'); }
    return e; };
  const m2 = Object.assign({}, meta, { paid_with: 'card-on-file' }); let pi = null, sub = null; const due = off(q.dueCents);
  const planParams = { customer: customer.id, items: [{ price: price.id, quantity: 1 }], default_payment_method: card.pm, ...(planDisc.length ? { discounts: planDisc } : {}), description, payment_settings: { payment_method_types: ['card'], save_default_payment_method: 'on_subscription' } };
  if (due > 0) await dupGuard(stripe, body, customer.id, due, playerName);
  if (q.mode === 'charge') {
    try { pi = await stripe.paymentIntents.create({ amount: due, currency: 'usd', customer: customer.id, payment_method: card.pm, payment_method_types: ['card'], confirm: true, description: `${prog.short} · ${q.lines[0].label} · ${playerName}`.slice(0, 1000), metadata: m2, receipt_email: parent.email }, { idempotencyKey: idem ? 'enrollpay_' + idem : undefined }); }
    catch (e) { throw declined(e); }
    if (pi.status !== 'succeeded') { try { await stripe.paymentIntents.cancel(pi.id); } catch (e) { /* it expires on its own */ } throw S.err(402, 'card_check', 'Your bank wants to confirm this card. Use the secure payment page.'); }
    const id = 'app_' + pi.id;
    sub = await stripe.subscriptions.create(Object.assign({}, planParams, { billing_cycle_anchor: q.anchorUnix, proration_behavior: 'none', metadata: Object.assign({}, m2, { session: id }) }), { idempotencyKey: 'plan_' + id });
  } else {
    const extra = q.mode === 'cycle' ? { payment_behavior: 'error_if_incomplete' } : { billing_cycle_anchor: q.anchorUnix, proration_behavior: 'none' };
    try { sub = await stripe.subscriptions.create(Object.assign({}, planParams, extra, { metadata: m2 }), { idempotencyKey: idem ? 'enrollplan_' + idem : undefined }); }
    catch (e) { throw declined(e); }
  }
  const id = pi ? 'app_' + pi.id : 'app_' + sub.id;
  try { if (!(customer.invoice_settings && customer.invoice_settings.default_payment_method)) await stripe.customers.update(customer.id, { invoice_settings: { default_payment_method: card.pm } }); } catch (e) { /* the plan has the card */ }
  if (promo && opts && opts.promo && opts.promo.redeem) { try { await opts.promo.redeem(promo.code, { player: playerName, email: parent.email }); } catch (e) { /* enrolled with the code; the count misses one */ } }
  const paid = q.mode === 'charge' ? due : q.mode === 'cycle' ? off(plan.monthly * 100) : 0;
  /* shaped like a finished Checkout, so the roster, the messages and the consent follow the one path */
  const session = { id, object: 'app.payment', status: 'complete', mode: q.mode === 'charge' ? 'payment' : 'subscription', payment_status: 'paid', amount_total: paid, customer: customer.id, customer_details: { email: parent.email, name: parent.name, phone: parent.phone }, subscription: sub.id, payment_intent: pi ? pi.id : null, metadata: Object.assign({ price: price.id, description }, m2) };
  return { id, session, sub, paid, card: { brand: card.brand, last4: card.last4 }, player: playerName, enrollment: enrollmentOf(sub, m2),
    quote: Object.assign({ lines: q.lines, dueCents: due, then: q.then, startLabel: q.startLabel, mode: q.mode }, sib ? { discount: { label: sibLabel, percent: sib } } : {}, promo ? { promo: { code: promo.code, words: promo.words, lasts: promo.lasts, offCents: sibOff(q.dueCents) - due } } : {}) };
}

/* The customized plan (owner, Dec 16, 2026): a pro or high-level player has a schedule and a price the academy sets for them:
   "we handle it in the backend. We create a customized price for them, and that's it." For ITF Pro only. An owner gives the family,
   the player, the monthly price, the days and a note; the family gets a link to Stripe Checkout. The plan starts the day they pay:
   Stripe charges the rest of this month by the day, then the full price on the 1st of every month, on the same card.
   The price is a real Stripe price made for this one player on the Full Time product (never a catalog price, no lookup key), so the
   invoice, the Admin list and the family's Billing page all show it. Nothing is hidden: who set it, when and why is kept in
   customPlans (see index.js) and on the plan's own metadata. */
const CUSTOM = { program: 'itf', min: 1, max: 20000 };
async function createCustomSession(stripe, body, who) {
  const { player, parent, playerName } = validatePeople(Object.assign({}, body, { agree: true }));
  const prog = CAT.program(CUSTOM.program); if (!prog) throw S.err(500, 'program', 'ITF Pro is not in the catalog.');
  const usd = Math.round(Number(body.monthly) * 100) / 100;
  if (!Number.isFinite(usd) || usd < CUSTOM.min || usd > CUSTOM.max) throw S.err(400, 'monthly', `A monthly price from $${CUSTOM.min} to $${CUSTOM.max.toLocaleString('en-US')}.`);
  const days = (Array.isArray(body.days) ? body.days : []).filter((d) => DOWS.includes(d)).sort((x, y) => DOWS.indexOf(x) - DOWS.indexOf(y));
  const label = S.clean(body.label, 80) || 'Customized program';
  const note = S.clean(body.note, 300);
  if (!note) throw S.err(400, 'note', 'Say in a few words why this price (it is kept with the plan).');
  const today = body._today || CAL.todayET(); const anchor = CAL.unixET(CAL.nextFirst(today), 6, 0);
  const customer = await S.findOrCreateCustomer(stripe, parent);
  const price = await stripe.prices.create({ currency: 'usd', unit_amount: Math.round(usd * 100), recurring: { interval: 'month' }, product: prog.product, nickname: `${prog.short} · ${label} · ${playerName}`.slice(0, 250),
    metadata: { kind: 'custom', program: prog.id, player: playerName, by: (who && who.email) || '', source: 'proworld-backend' } });
  const meta = { kind: 'program', custom: 'yes', program: prog.id, program_name: prog.name, plan: 'custom', plan_label: label, monthly_usd: String(usd), days: days.join(','), player: playerName, player_dob: player.dob, parent: parent.name, parent_phone: parent.phone, terms: TERMS, sms_opt_in: 'no', start: today, anchor: String(anchor), qbo_class: prog.qbo, source: 'proworld-backend', by: 'staff:' + ((who && who.email) || ''), custom_note: note };
  Object.assign(meta, QB.forPlan(prog, null, { label: label, start: today, child: playerName }));
  const description = `${prog.short} · ${label}${days.length ? ' · ' + days.join('/') : ''} · ${playerName}`;
  const money2 = '$' + usd.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(usd) ? 0 : 2 });
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription', customer: customer.id, customer_update: { name: 'auto', address: 'auto' }, payment_method_types: ['card'], billing_address_collection: 'auto',
    line_items: [{ price: price.id, quantity: 1 }],
    subscription_data: { billing_cycle_anchor: anchor, proration_behavior: 'create_prorations', description, metadata: meta },
    custom_text: { submit: { message: `${prog.short}, ${label}: ${money2} a month. Today you pay the rest of this month by the day; then ${money2} on the 1st of every month on this card. Cancel from your account any time before the 1st. By paying you accept the enrollment agreement, photos and videos in our marketing included: ${SITE}/enroll/agreement`.slice(0, 1190) } },
    success_url: `${SITE}/enroll/done?s={CHECKOUT_SESSION_ID}`, cancel_url: `${SITE}/enroll?p=${prog.id}`,
    metadata: Object.assign({ price: price.id, description }, meta)
  }, { idempotencyKey: body.idempotency ? 'custom_' + S.clean(body.idempotency, 60) : undefined });
  return { url: session.url, id: session.id, price: price.id, record: { player: playerName, parent: parent.name, email: parent.email, program: prog.id, label, monthly: usd, days, note, session: session.id, price: price.id } };
}

/* ── the plan behind a paid start-month payment ──
   Finds the subscription already created for a session (by its metadata), or creates it: the family's plan on the saved card, anchored
   to the 1st recorded on the session, no proration. Safe to call any number of times (the thank-you page, the nightly sweep, a staff retry). */
function paymentMethodOf(session) {
  const pi = session.payment_intent;
  if (!pi || typeof pi === 'string') return null;
  return typeof pi.payment_method === 'string' ? pi.payment_method : pi.payment_method && pi.payment_method.id || null;
}
function isProgramPayment(session) {
  return !!(session && session.mode === 'payment' && session.metadata && session.metadata.kind === 'program' && session.payment_status === 'paid');
}
async function findEnrollment(stripe, customerId, sessionId) {
  for await (const sub of stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100, expand: ['data.items.data.price'] })) {
    if (sub.metadata && sub.metadata.session === sessionId) return sub;
  }
  return null;
}
async function ensureEnrollment(stripe, session, log) {
  log = log || (() => {});
  if (!isProgramPayment(session)) return null;
  const customer = S.customerId(session.customer);
  const existing = await findEnrollment(stripe, customer, session.id);
  if (existing) return existing;
  const m = session.metadata;
  const full = session.payment_intent && typeof session.payment_intent === 'object' ? session : await stripe.checkout.sessions.retrieve(session.id, { expand: ['payment_intent'] });
  const pm = paymentMethodOf(full);
  if (!pm) throw S.err(409, 'no_card', 'The payment is in, but Stripe has not reported the saved card yet.');
  const { prog, plan, price } = await S.monthlyPlanPrice(stripe, m.program, m.plan);
  const now = Math.floor(CLOCK() / 1000);
  let anchor = parseInt(m.anchor, 10) || 0;
  const meta = Object.assign({}, m, { session: session.id });
  delete meta.price; delete meta.description;
  if (anchor <= now + 60) {
    // The 1st already passed before the plan was created (the page was never opened and the sweep ran late): start on the next 1st and flag it.
    anchor = CAL.unixET(CAL.nextFirst(CAL.todayET(new Date(CLOCK()))), 6, 0);
    meta.needs_review = 'plan created after its first 1st — check the missed month';
    log(`enrollment ${session.id}: anchor passed, moved to ${CAL.dateOfUnixET(anchor)} (flagged)`);
  }
  await stripe.customers.update(customer, { invoice_settings: { default_payment_method: pm } });   // one-off charges on file use the same card
  const sub = await stripe.subscriptions.create({
    customer, items: [{ price: price.id, quantity: 1 }], default_payment_method: pm,
    ...((m.coupon && m.sibling) || m.promo_coupon ? { discounts: [m.coupon && m.sibling ? { coupon: m.coupon } : null, m.promo_coupon ? { coupon: m.promo_coupon } : null].filter(Boolean) } : {}),
    billing_cycle_anchor: anchor, proration_behavior: 'none',
    description: m.description || `${prog.short} · ${plan.label} · ${m.player || ''}`,
    metadata: meta,
    payment_settings: { payment_method_types: ['card'], save_default_payment_method: 'on_subscription' }
  }, { idempotencyKey: 'plan_' + session.id });
  log(`enrollment ${session.id}: plan ${sub.id} for ${m.player}, first invoice ${CAL.dateOfUnixET(anchor)}`);
  return sub;
}
/* Any paid Checkout that saved a card makes that card the family's card on file, once — a one-time payment (camps, packs, lessons)
   through its payment intent, or a subscription Checkout created (a start on a 1st, the staff test) through the plan's own card.
   Without this, the card sits on the plan only and a private, a camp or a drop-in charged to the file would fail. */
async function ensureCardOnFile(stripe, session, sub) {
  if (!session || !session.customer) return null;
  let pm = null;
  if (session.mode === 'payment' && session.payment_status === 'paid') pm = paymentMethodOf(session);
  else if (session.mode === 'subscription') {
    const s = sub || (session.subscription && typeof session.subscription === 'object' ? session.subscription : null);
    const d = s && s.default_payment_method;
    pm = typeof d === 'string' ? d : d && d.id || null;
  }
  if (!pm) return null;
  const c = typeof session.customer === 'object' ? session.customer : await stripe.customers.retrieve(session.customer);
  if (!c || (c.invoice_settings && c.invoice_settings.default_payment_method)) return null;
  await stripe.customers.update(c.id, { invoice_settings: { default_payment_method: pm } });
  return pm;
}

/* One-time purchases: camps, flex packs, weekly, drop-ins, fitness packs, lesson packages, private lessons, court reservations. */
/* F-107: what a Spring semester costs today. Before Jan 4 the whole price; after it, the days left (calendar days, the start day counted,
   Q33); the second child of a family gets the sibling discount on that (Q33). */
const dayCount = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000) + 1;
function semLastJoin(T) { const p = CAL.parts(T.start); const y = p.m === 11 ? p.y + 1 : p.y, m = (p.m + 1) % 12; return CAL.ymd(y, m, Math.min(p.d, CAL.daysInMonth(y, m))); }
function semesterQuote(fullCents, today, sibPct) {
  const T = CAT.SEMESTER;
  if (today > T.end) throw S.err(400, 'items', 'The Spring semester is over.');
  /* owners, Dec 20, 2026: a late joiner pays the days left, but only up to one month after the semester starts; after that, monthly plans only */
  if (today > semLastJoin(T)) throw S.err(400, 'items', 'The semester price is for a start in its first month. Pick a monthly plan. Nothing was charged.');
  const start = today > T.start ? today : T.start;
  const total = dayCount(T.start, T.end); const left = dayCount(start, T.end);
  const pro = left < total ? Math.round(fullCents * left / total) : fullCents;
  const due = sibPct ? Math.round(pro * (100 - sibPct) / 100) : pro;
  return { start, end: T.end, total, left, fullCents, proCents: pro, dueCents: due, sibling: sibPct || 0 };
}
/* A sibling for a semester: another child with a running monthly plan, or another child whose semester this family already paid. */
async function hasSemesterSibling(stripe, customerId, playerName) {
  if (await hasSibling(stripe, customerId, playerName)) return true;
  try {
    const r = await stripe.paymentIntents.list({ customer: customerId, limit: 100 });
    return (r.data || []).some((x) => x.status === 'succeeded' && x.metadata && x.metadata.semester === CAT.SEMESTER.id && x.metadata.player && !sameName(x.metadata.player, playerName));
  } catch (e) { return false; }
}
/* F-154: a camp is sold by the day or by the week. The family names the days (or weeks) before paying, and how many it named IS the
   quantity, whatever the page sent; they go on the payment's description (receipt, invoice, Admin's payment list) and in its metadata as
   camp_days. One such line per purchase. The old packages of days are not sold any more (Antonio, Dec 22, 2026). */
/* the player's shirt size from the form (optional): it goes to the player's record as enroll.size, and the director's gift package task reads it */
const SIZES = ['YS', 'YM', 'YL', 'YXL', 'S', 'M', 'L', 'XL', 'XXL'];
const sizeOf = (body) => { const v = String((body && body.player && body.player.size) || '').trim().toUpperCase(); return SIZES.includes(v) ? v : ''; };
function campItems(items, body) {
  const all = CAT.oneTimeLines(); const lineOf = (i) => all[S.clean(i && i.lookup, 80)];
  const camps = items.filter((i) => { const l = lineOf(i); return l && l.kind === 'camp' && (l.by || l.legacy); });
  if (camps.some((i) => lineOf(i).legacy)) throw S.err(400, 'items', 'This camp is sold by the day or by the week now. Pick one of those. Nothing was charged.');
  if (!camps.length) return { items, pick: null };
  if (camps.length > 1) throw S.err(400, 'days', 'Buy one camp option at a time. Nothing was charged.');
  let got = null;
  try { got = CAT.campDaysPicked(lineOf(camps[0]), body.campDays, body._today || CAL.firstCampDay()); } catch (e) { throw S.err(400, 'days', e.message); }
  return { items: items.map((i) => i === camps[0] ? Object.assign({}, i, { qty: got.length }) : i), pick: { dates: got.map((x) => x.date), words: got.map((x) => x.label).join(', ') } };
}
async function createOneTimeSession(stripe, body, opts) {
  const { player, parent, playerName } = validatePeople(body);
  let items = Array.isArray(body.items) ? body.items.slice(0, 10) : [];
  if (!items.length) throw S.err(400, 'items', 'Nothing to buy.');
  const camp = campItems(items, body); items = camp.items; const campPick = camp.pick;
  const customer = await S.findOrCreateCustomer(stripe, parent);
  const line_items = []; const labels = []; const quoteLines = []; let total = 0; let kinds = new Set(); const qbLines = [];
  let sem = null;
  for (const it of items) {
    const qty = Math.max(1, Math.min(20, parseInt(it.qty, 10) || 1));
    const { line, price } = await S.oneTimeLine(stripe, S.clean(it.lookup, 80));
    if (line.kind === 'trial') continue;                                        // free: nothing to charge (registered below)
    if (line.kind === 'semester') { if (items.length > 1) throw S.err(400, 'items', 'A semester is paid on its own.'); sem = { line, price }; }
    /* F-155: a pack is shown on Stripe's page under its own product ('… 10 FLEX Sessions'), at the catalog's price. Until the sync has
       made that product, the program's own price line is used, as before. */
    let own = null; if (line.kind === 'pack' && line.sessions > 1) { try { const pr = await stripe.products.retrieve(require('./catalog-sync').packProduct(line.lookup)); if (pr && pr.active !== false && !pr.deleted) own = pr.id; } catch (e) { own = null; } }
    line_items.push(own ? { price_data: { currency: 'usd', product: own, unit_amount: price.unit_amount }, quantity: qty } : { price: price.id, quantity: qty }); labels.push(line.label + (qty > 1 ? ' × ' + qty : '')); quoteLines.push({ label: line.label + (qty > 1 ? ' × ' + qty : ''), cents: price.unit_amount * qty }); total += price.unit_amount * qty; kinds.add(line.kind); qbLines.push(line);
  }
  const note = S.clean(body.note, 200);
  if (!line_items.length) {                                                       // free trial only: register the family, no payment
    await stripe.customers.update(customer.id, { metadata: { last_trial: CAL.todayET() + ' · ' + playerName } });
    const trialLine = items.map((i) => CAT.oneTimeLines()[S.clean(i.lookup, 80)]).find((l) => l && l.kind === 'trial');
    return { url: `${SITE}/enroll/done?trial=1&p=${encodeURIComponent(playerName)}`, id: null, quote: { lines: [{ label: 'FREE Trial Session', cents: 0 }], dueCents: 0 },
      trial: { player, parent, playerName, program: trialLine ? trialLine.program : 'soccer', customer: customer.id, by: parent.by, terms: termsOf(body) } };
  }
  let semMeta = null, discounts = null, semOff = 0;
  if (sem) {
    const prog = CAT.program(sem.line.program); const need = Math.min(sem.line.days, prog.days.length);
    const picked = [...new Set(Array.isArray(body.days) ? body.days.filter((d) => prog.days.includes(d)) : [])].sort((a, b) => DOWS.indexOf(a) - DOWS.indexOf(b));
    const sched = sem.line.days >= prog.days.length ? prog.days.slice() : picked;
    if (sched.length !== need) throw S.err(400, 'days', `Pick ${need} training day${need > 1 ? 's' : ''}.`);
    let running = [];
    try { running = ((await stripe.subscriptions.list({ customer: customer.id, status: 'all', limit: 100 })).data || []).filter((x) => RUNNING.includes(x.status) && x.metadata && x.metadata.kind === 'program' && x.metadata.program === prog.id && sameName(x.metadata.player, playerName)); } catch (e) { running = []; }
    if (running.length) throw S.err(409, 'already', `${String(playerName).split(' ')[0]} already has a monthly ${sem.line.label.split(' · ')[0]} plan. To switch to the semester, ask Admin. Nothing was charged.`);
    const pct = siblingPercent(opts); const sib = pct && await hasSemesterSibling(stripe, customer.id, playerName) ? pct : 0;
    const q = semesterQuote(sem.price.unit_amount, body._today || CAL.todayET(), sib);
    semMeta = { semester: CAT.SEMESTER.id, program: prog.id, plan: sem.line.plan, days: sched.join(','), start: q.start, end: q.end };
    if (sib) semMeta.sibling = String(sib);
    quoteLines[0].label += ' · ' + CAT.SEMESTER.dates; labels[0] += ' · ' + sched.join('/');
    const off = q.fullCents - q.dueCents;
    if (off > 0) {
      const why = [q.proCents < q.fullCents ? `Joining ${q.start}: ${q.left} of ${q.total} days` : '', sib ? `${SIBLING.name} ${sib}%` : ''].filter(Boolean).join(' + ');
      try {
        const c = await stripe.coupons.create({ amount_off: off, currency: 'usd', duration: 'once', max_redemptions: 1, name: why.slice(0, 40), metadata: { kind: 'semester', source: 'proworld-backend' } });
        discounts = [{ coupon: c.id }]; semOff = off;
        if (q.proCents < q.fullCents) quoteLines.push({ label: `Joining ${q.start}: ${q.left} of ${q.total} days`, cents: q.proCents - q.fullCents });
        if (sib) quoteLines.push({ label: `${SIBLING.name} ${sib}%`, cents: q.dueCents - q.proCents });
        total = q.dueCents;
      } catch (e) { if (e && e.status) throw e; semMeta.needs_review = `${why} was not applied (Stripe refused the coupon): refund ${(off / 100).toFixed(2)} by hand`; delete semMeta.sibling; }
    }
  }
  const description = labels.join(' + ') + ' · ' + playerName + (campPick ? ' · ' + campPick.words : '') + (note ? ' · ' + note : '');
  const meta = { kind: [...kinds].join(','), player: playerName, player_dob: player.dob, parent: parent.name, parent_phone: parent.phone, terms: termsOf(body), sms_opt_in: body.smsOptIn === true ? 'yes' : 'no', items: items.map((i) => i.lookup + (i.qty > 1 ? 'x' + i.qty : '')).join(','), note, source: 'proworld-backend', by: parent.by };
  if (campPick) meta.camp_days = campPick.dates.join(',');
  Object.assign(meta, QB.forLines(qbLines, { when: (sem && sem.line ? CAT.SEMESTER.start : campPick ? campPick.dates[0] : CAL.todayET()), child: playerName }));
  if (semMeta) Object.assign(meta, semMeta, sizeOf(body) ? { size: sizeOf(body) } : {});
  /* owners, Dec 20, 2026: a promo code may apply to anything, a semester too. It is taken off what is left after the days-left price and the
     sibling discount; Checkout takes one coupon, so the two are one coupon then. */
  const promo = await promoFor(body, opts, total);
  if (promo) {
    let c = null;
    try { c = await stripe.coupons.create({ amount_off: promo.offCents + semOff, currency: 'usd', duration: 'once', max_redemptions: 1, name: ('Promo ' + promo.code + ': ' + promo.words).slice(0, 40), metadata: { kind: 'promo', code: promo.code, source: 'proworld-backend' } }); }
    catch (e) { throw S.err(409, 'promo', 'The code could not be applied right now. Nothing was charged. Ask Admin.'); }
    discounts = [{ coupon: c.id }]; meta.promo = promo.code; meta.promo_off = String(promo.offCents);
    quoteLines.push({ label: `Promo code ${promo.code} (${promo.words})`, cents: -promo.offCents }); total = promo.payCents;
  }
  const session = await openCheckout(stripe, Object.assign(discounts ? { discounts } : {}, {
    mode: 'payment',
    customer: customer.id,
    customer_update: { name: 'auto', address: 'auto' },
    line_items,
    payment_method_types: ['card'],
    payment_intent_data: { description: description.slice(0, 1000), metadata: meta, setup_future_usage: 'off_session' },
    invoice_creation: { enabled: true, invoice_data: { description: description.slice(0, 1500), metadata: meta } },
    metadata: meta,
    success_url: `${SITE}/enroll/done?s={CHECKOUT_SESSION_ID}`,
    cancel_url: sameSite(body.cancel_url) || `${SITE}/enroll`
  }), { idempotencyKey: body.idempotency ? 'buy_' + S.clean(body.idempotency, 60) : undefined });
  return { url: session.url, id: session.id, quote: { lines: quoteLines, dueCents: total } };
}

/* Add-ons in one tap (Dec 17, 2026, the full-day brief: "Add to Mia's plan": fitness, soccer, a single session, a pack, a camp day.
   "Each is one tap on the card on file ... and has a receipt in billing history."). The same lines and prices as the payment page; the
   card on file of the signed-in parent is charged now. A semester and a free trial keep their own paths. A card the bank declines
   charges nothing; a bank that wants to check the card sends the parent to the payment page. */
/* R-009, duplicate-charge guard (Dec 17, 2026): the same child, the same day, the same amount on the card on file needs a second
   confirmation. The first try answers 409 'duplicate' and charges nothing; the page asks, and the second try carries again:true.
   A fully refunded charge does not count. If Stripe cannot be read, the payment goes ahead as before. */
/* Promo codes the owners make (row 332, Dec 19, 2026). The record and the check live in lib/promo.js (Coaches and Admin); here the
   code takes its amount off a one-time payment: a pack, a single session, a week, a camp. Not a monthly plan and not the semester:
   those keep their own named discounts until the owners say what a code means there. `opts.promo` = { check(code, cents), redeem(code, info) }.
   A code that does not work stops the payment with its reason; nothing is charged at the full price by surprise. */
async function promoFor(body, opts, total) {
  const code = S.clean(body && body.promo, 30); if (!code) return null;
  if (!opts || !opts.promo || !opts.promo.check) throw S.err(400, 'promo', 'Promo codes cannot be used here. Ask Admin. Nothing was charged.');
  const r = await opts.promo.check(code, total);
  if (!r || !r.ok) throw S.err(400, 'promo', ((r && r.message) || 'That code does not work.') + ' Nothing was charged.');
  if (!(r.offCents > 0)) return null;
  if (r.payCents < MIN_CHARGE_CENTS) throw S.err(400, 'promo', 'With this code nothing is left to pay, and a card cannot be charged $0. Ask Admin to book it. Nothing was charged.');
  return r;
}
const PROMO_ONLY = 'A promo code does not work on the semester price. Ask Admin to apply it. Nothing was charged.';
async function promoMonthly(body, opts) {
  const code = S.clean(body && body.promo, 30); if (!code) return null;
  if (!opts || !opts.promo || !opts.promo.check) throw S.err(400, 'promo', 'Promo codes cannot be used here. Ask Admin. Nothing was charged.');
  const r = await opts.promo.check(code, null);
  if (!r || !r.ok) throw S.err(400, 'promo', ((r && r.message) || 'That code does not work.') + ' Nothing was charged.');
  if (!(Number(r.value) > 0)) return null;
  return { code: r.code, kind: r.kind === 'percent' ? 'percent' : 'amount', value: Number(r.value), words: r.words, lasts: r.lasts === 'always' ? 'always' : 'once' };
}
/* One Stripe coupon per code and length, made the first time it is needed (the sibling discount works the same way). */
async function promoPlanCoupon(stripe, promo) {
  const id = ('promo_' + promo.code + '_' + promo.lasts + '_' + promo.kind + String(promo.value).replace('.', 'p')).toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 60);
  try { const c = await stripe.coupons.retrieve(id); if (c && c.valid !== false) return id; } catch (e) { /* not made yet */ }
  await stripe.coupons.create(Object.assign({ id, duration: promo.lasts === 'always' ? 'forever' : 'once', name: ('Promo ' + promo.code).slice(0, 40), metadata: { kind: 'promo', code: promo.code, source: 'proworld-backend' } }, promo.kind === 'percent' ? { percent_off: promo.value } : { amount_off: Math.round(promo.value * 100), currency: 'usd' }));
  return id;
}
async function dupGuard(stripe, body, customerId, cents, playerName) {
  if (body && body.again === true) return;
  let hit = null;
  try {
    const today = (body && body._today) || CAL.todayET(); const r = await stripe.charges.list({ customer: customerId, created: { gte: Math.floor(Date.now() / 1000) - 26 * 3600 }, limit: 100 });
    const nm = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
    hit = ((r && r.data) || []).find((ch) => ch && ch.status === 'succeeded' && ch.amount === cents && (ch.amount_refunded || 0) < ch.amount && nm((ch.metadata || {}).player) === nm(playerName) && CAL.dateOfUnixET(ch.created) === today) || null;
  } catch (e) { hit = null; }
  if (hit) throw S.err(409, 'duplicate', `${playerName} was already charged $${(cents / 100).toFixed(2)} today. Nothing was charged now. If a second payment of the same amount is meant, tap the button again.`);
}
async function payOneTimeOnFile(stripe, body, card, opts) {
  if (!card || !card.pm || !card.customer) throw S.err(409, 'no_card', 'There is no card on file. Use the secure payment page.');
  const { player, parent, playerName } = validatePeople(body);
  let items = Array.isArray(body.items) ? body.items.slice(0, 10) : [];
  if (!items.length) throw S.err(400, 'items', 'Nothing to buy.');
  const camp = campItems(items, body); items = camp.items; const campPick = camp.pick;
  const customer = await S.findOrCreateCustomer(stripe, parent);
  if (customer.id !== card.customer) throw S.err(409, 'no_card', 'The card on file belongs to another account. Use the secure payment page.');
  const labels = []; const quoteLines = []; let total = 0; const kinds = new Set(); const qbLines = [];
  for (const it of items) {
    const qty = Math.max(1, Math.min(20, parseInt(it.qty, 10) || 1));
    const { line, price } = await S.oneTimeLine(stripe, S.clean(it.lookup, 80));
    if (line.kind === 'trial' || line.kind === 'semester') throw S.err(400, 'items', 'This one is paid on the secure payment page.');
    const l = line.label + (qty > 1 ? ' × ' + qty : '');
    labels.push(l); quoteLines.push({ label: l, cents: price.unit_amount * qty }); total += price.unit_amount * qty; kinds.add(line.kind); qbLines.push(line);
  }
  if (!(total > 0)) throw S.err(400, 'items', 'Nothing to pay.');
  const note = S.clean(body.note, 200);
  const description = labels.join(' + ') + ' · ' + playerName + (campPick ? ' · ' + campPick.words : '') + (note ? ' · ' + note : '');
  const meta = { kind: [...kinds].join(','), player: playerName, player_dob: player.dob, parent: parent.name, parent_phone: parent.phone, terms: termsOf(body), sms_opt_in: body.smsOptIn === true ? 'yes' : 'no', items: items.map((i) => i.lookup + (i.qty > 1 ? 'x' + i.qty : '')).join(','), note, source: 'proworld-backend', by: parent.by, paid_with: 'card-on-file' };
  if (campPick) meta.camp_days = campPick.dates.join(',');
  Object.assign(meta, QB.forLines(qbLines, { when: campPick ? campPick.dates[0] : CAL.todayET(), child: playerName }));
  const promo = await promoFor(body, opts, total);
  if (promo) { meta.promo = promo.code; meta.promo_off = String(promo.offCents); quoteLines.push({ label: `Promo code ${promo.code} (${promo.words})`, cents: -promo.offCents }); total = promo.payCents; }
  const idem = body.idempotency ? S.clean(body.idempotency, 60) : '';
  await dupGuard(stripe, body, customer.id, total, playerName);
  let pi = null;
  try { pi = await stripe.paymentIntents.create({ amount: total, currency: 'usd', customer: customer.id, payment_method: card.pm, payment_method_types: ['card'], confirm: true, description: description.slice(0, 1000), metadata: meta, receipt_email: parent.email }, { idempotencyKey: idem ? 'addon_' + idem : undefined }); }
  catch (e) {
    const t = String((e && e.type) || ''); const c = String((e && e.code) || '');
    if (/card_error|StripeCardError/i.test(t) || /card_declined|expired_card|incorrect_cvc|insufficient_funds|authentication_required|payment_intent_authentication_failure/.test(c)) {
      const chk = /authentication/.test(c); throw S.err(402, chk ? 'card_check' : 'declined', chk ? 'Your bank wants to confirm this card. Use the secure payment page.' : 'Your card was declined. Try another card.'); }
    throw e;
  }
  if (pi.status !== 'succeeded') { try { await stripe.paymentIntents.cancel(pi.id); } catch (e) { /* it expires on its own */ } throw S.err(402, 'card_check', 'Your bank wants to confirm this card. Use the secure payment page.'); }
  if (promo && opts.promo.redeem) { try { await opts.promo.redeem(promo.code, { player: playerName, email: parent.email }); } catch (e) { /* paid with the code; the count misses one */ } }
  const id = 'app_' + pi.id;
  /* shaped like a finished Checkout, so the roster, the messages and the consent follow the one path */
  const session = { id, object: 'app.payment', status: 'complete', mode: 'payment', payment_status: 'paid', amount_total: total, customer: customer.id, customer_details: { email: parent.email, name: parent.name, phone: parent.phone }, subscription: null, payment_intent: pi.id, metadata: Object.assign({ description }, meta) };
  return { id, session, sub: null, paid: total, card: { brand: card.brand, last4: card.last4 }, player: playerName, what: labels.join(' + '), quote: { lines: quoteLines, dueCents: total, mode: 'once' } };
}

/* What the thank-you page shows once Stripe sends the family back. For a paid start month this is also where the plan gets created. */
function enrollmentOf(sub, m) {
  const end = S.periodEnd(sub);
  const nextDate = end ? CAL.dateOfUnixET(end) : null;
  const prog = CAT.program(m.program); const plan = CAT.plan(m.program, m.plan);
  let nextCents = null; if (plan && nextDate) nextCents = plan.every ? plan.monthly * 100 : CAL.firstChargeCents(plan.monthly * 100, nextDate, m.start);
  return { program: prog ? prog.name : m.program_name, plan: plan ? plan.label : m.plan_label, days: (m.days || '').split(',').filter(Boolean), start: m.start, subscription: sub.id, status: sub.status, next: nextDate ? { date: nextDate, cents: nextCents } : null, cycle: plan ? CAT.cycleWord(plan) : 'a month' };
}
async function sessionStatus(stripe, id, log, ctx) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(id || '')) throw S.err(400, 'session', 'Bad session id.');
  ctx = ctx || {};
  const s = await stripe.checkout.sessions.retrieve(id, { expand: ['subscription', 'customer', 'invoice', 'line_items', 'payment_intent'] });
  const out = { status: s.status, paymentStatus: s.payment_status, mode: s.mode, paid: s.amount_total || 0, player: s.metadata && s.metadata.player, promo: (s.metadata && s.metadata.promo) || '', email: s.customer_details && s.customer_details.email, lines: (s.line_items ? s.line_items.data : []).map((l) => ({ label: l.description, cents: l.amount_total })) };
  let sub = null;
  if (s.mode === 'subscription' && s.subscription) {
    sub = s.subscription;
    out.enrollment = enrollmentOf(sub, sub.metadata || {});
    try { await ensureCardOnFile(stripe, s, sub); } catch (e) { /* the plan still charges its own card; the next sweep tries again */ }
  } else if (isProgramPayment(s)) {
    try { sub = await ensureEnrollment(stripe, s, log); if (sub) out.enrollment = enrollmentOf(sub, Object.assign({}, s.metadata, sub.metadata || {})); }
    catch (e) { out.enrollment = { pending: true, program: s.metadata.program_name, plan: s.metadata.plan_label, days: (s.metadata.days || '').split(',').filter(Boolean), start: s.metadata.start, error: e.message }; }
  } else if (s.mode === 'payment') {
    try { await ensureCardOnFile(stripe, s); } catch (e) { /* the card is still attached; the next charge-on-file reports it */ }
  }
  // the roster and the messages — the same minute the family lands here (the nightly sweep repeats it harmlessly)
  if (ctx.db && s.status === 'complete') {
    try { const rec = await ROSTER.record(ctx.db, stripe, s, sub, { log, mode: ctx.mode }); if (rec) out.roster = { player: rec.player || null, created: !!rec.created, tryout: rec.tryout || null }; await SMS.consentFromSession(ctx.db, s, rec); }
    catch (e) { out.rosterError = e.message; if (log) log('roster error ' + s.id + ': ' + e.message); }
  }
  // Oct 24 audit: the thank-you page is reached with the session id in the address bar, so the answer carries no card-portal link and no e-mail;
  // a signed-in family gets the portal link from /api/family/portal.
  delete out.email;
  return out;
}

// the clock, replaceable by the tests (their fixtures live in October 2026 and must not age)
let CLOCK = () => Date.now();
function _setClock(f) { CLOCK = f || (() => Date.now()); }
module.exports = { TERMS, semLastJoin, promoFor, PROMO_ONLY, _setClock, semesterQuote, openCheckout, payMonthlyOnFile, payOneTimeOnFile, monthlyQuote, siblingPercent, siblingCoupon, createCustomSession, createMonthlySession, createOneTimeSession, sessionStatus, ensureEnrollment, ensureCardOnFile, findEnrollment, isProgramPayment, enrollmentOf, SITE, money };
