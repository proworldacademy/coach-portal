/* The timed rules, run every morning at 05:05 Delray Beach time (an hour before the 1st-of-month invoices are created at 06:00):
   0. Paid checkouts without their follow-through: the plan for a paid start month, and the roster record + the messages for
      every paid checkout (program, pack, camp, week, drop-in) — in case the family closed the tab before the thank-you page.
   1. First-invoice credits: in the week before a 1st, each monthly subscription whose coming month is short — a school break, or a plan
      that starts later than the month's first training day — gets a credit line (full price minus the training-day charge) so the invoice
      shows the full tuition and the credit; the family is told. A month with no training days (June, July) pauses collection for that
      month instead — invoices created while paused are voided. Each subscription is flagged per month, so a day's run can be repeated safely.
   2. The late-fee timeline: a tuition invoice still open on the 2nd gets the family a "didn't go through" text; still open after the
      5th, a $50 late-fee invoice on the 6th; on the 10th the subscription is marked on hold (the attendance list drops the player);
      on the 15th the subscription is cancelled and the spot released. Flags on the invoice and the subscription make every step run once.
   3. Holds that were paid: a hold put on for an unpaid invoice is released the morning after the invoice is paid.
   `ctx` carries the database handle and the Stripe mode; without it (the tests, a dry run) the roster and the messages are skipped. */
'use strict';
const CAL = require('./calendar');
const CAT = require('./catalog');
const S = require('./stripe');
const CHECKOUT = require('./checkout');
const ROSTER = require('./roster');
const SMS = require('./sms');

const RULES = CAL.RULES;
const LATE = RULES.late_policy;
const monthlyLookups = () => new Set(CAT.PROGRAMS.flatMap((p) => p.plans.filter((x) => !x.every).map((x) => x.lookup)));   // plans on their own cycle (the staff test) get no break credits

async function phoneOf(stripe, customerId) {
  try { const c = await stripe.customers.retrieve(customerId); return { phone: c.phone || '', name: c.name || '', email: c.email || '' }; } catch (e) { return { phone: '', name: '', email: '' }; }
}

/* What the parent reads when a plan's charge did not go through: one e-mail and one line behind the bell (with a push). The words
   follow the late policy in billing-rules.json: with no late fee (owners, Dec 18, 2026) no fee and no pause is mentioned. */
const SITE = 'https://proworld-coach-portal.web.app';
const ADMIN_PHONE = '(561) 403-0008';
const usd = (c) => '$' + ((c || 0) / 100).toFixed(2).replace(/\.00$/, '');
function failedWords(x) {
  x = x || {}; const kid = String(x.player || '').trim().split(/\s+/)[0] || 'your player'; const parent = String(x.parent || '').trim().split(/\s+/)[0];
  const what = `The ${x.month ? x.month + ' ' : ''}payment for ${kid}'s ${x.program || 'program'} (${usd(x.cents)}) did not go through.`;
  const fee = LATE.late_fee_usd > 0 ? `Please pay by the ${LATE.grace_until_day}th to avoid the $${LATE.late_fee_usd} late fee.` : 'There is no late fee.';
  const text = `Hello${parent ? ' ' + parent : ''},\n\n${what} The card is tried again automatically.\n\nTo pay now or use another card, open Billing in the app:\n${SITE}/family#billing\n${x.url ? '\nOr pay the invoice here:\n' + x.url + '\n' : ''}\n${fee} Questions? Reply to this e-mail or call Admin at ${ADMIN_PHONE}.\n\nProWorld Academy\nIndividually built. Fully connected.`;
  return { subject: `ProWorld: the payment for ${kid} did not go through`, text, title: `Payment for ${kid} did not go through`, body: `${what} Open Billing to pay or use another card. ${fee}`, url: '/family#billing', tag: 'payment' };
}
function tellFamilyOf(db) {
  return async (email, m) => {
    const out = { mail: false, bell: false };
    try { await require('./mail').send(db, { to: email, subject: m.subject, text: m.text }); out.mail = true; } catch (e) { /* the bell line still goes */ }
    try { await require('./push').send(db, [email], m); } catch (e) { /* no phone on */ }
    try { await require('./notices').personal(db, email, m); out.bell = true; } catch (e) { /* the e-mail is the one that counts */ }
    return out;
  };
}

/* 0. Paid checkouts of the last two weeks: the plan behind a paid start month, then the roster + the messages (all idempotent). */
async function convertPaidEnrollments(stripe, today, log, ctx) {
  log = log || (() => {}); ctx = ctx || {};
  const report = { checked: 0, created: [], already: 0, recorded: [], errors: [] };
  const since = Math.floor(Date.now() / 1000) - 14 * 86400;
  for await (const session of stripe.checkout.sessions.list({ status: 'complete', created: { gte: since }, limit: 100, expand: ['data.payment_intent', 'data.subscription'] })) {
    const m = session.metadata || {};
    let sub = null;
    if (CHECKOUT.isProgramPayment(session)) {
      report.checked++;
      try {
        sub = await CHECKOUT.findEnrollment(stripe, S.customerId(session.customer), session.id);
        if (sub) report.already++;
        else { sub = await CHECKOUT.ensureEnrollment(stripe, session, log); if (sub) report.created.push({ session: session.id, subscription: sub.id, player: m.player }); }
      } catch (e) { report.errors.push({ session: session.id, player: m.player, error: e.message }); log(`error ${session.id}: ${e.message}`); continue; }
    } else if (session.mode === 'subscription' && session.subscription) {
      sub = typeof session.subscription === 'object' ? session.subscription : null;
      if (!sub) { try { sub = await stripe.subscriptions.retrieve(session.subscription, { expand: ['items.data.price'] }); } catch (e) { sub = { id: session.subscription }; } }
      if (sub && ['canceled', 'incomplete_expired'].includes(sub.status)) continue;      // a plan already cancelled (a test, a change of mind) is never put back on the roster
      try { await CHECKOUT.ensureCardOnFile(stripe, session, sub); } catch (e) { log(`card on file ${session.id}: ${e.message}`); }   // the plan's card becomes the family's card on file
    } else if (!(session.mode === 'payment' && session.payment_status === 'paid')) continue;
    if (!ctx.db) continue;
    try {
      const rec = await ROSTER.record(ctx.db, stripe, session, sub, { log, mode: ctx.mode });
      await SMS.consentFromSession(ctx.db, session, rec);
      if (rec && rec.fresh) report.recorded.push({ session: session.id, player: rec.player, what: rec.what });
    } catch (e) { report.errors.push({ session: session.id, player: m.player, error: 'roster: ' + e.message }); log(`roster error ${session.id}: ${e.message}`); }
  }
  return report;
}

function daysBetween(a, b) { const pa = CAL.parts(a), pb = CAL.parts(b); return Math.round((Date.UTC(pb.y, pb.m, pb.d) - Date.UTC(pa.y, pa.m, pa.d)) / 86400000); }

async function applyBreakCredits(stripe, today, log, ctx) {
  today = today || CAL.todayET(); log = log || (() => {}); ctx = ctx || {};
  const plans = monthlyLookups();
  const report = { checked: 0, credited: [], paused: [], skipped: 0, told: 0, errors: [] };
  for (const status of ['active', 'trialing', 'past_due']) {                               // 'trialing' = enrolled, first 1st still ahead
    for await (const sub of stripe.subscriptions.list({ status, limit: 100, expand: ['data.items.data.price'] })) {
      report.checked++;
      try {
        const item = sub.items && sub.items.data && sub.items.data[0];
        const price = item && item.price;
        if (!price || !plans.has(price.lookup_key)) { report.skipped++; continue; }
        const end = S.periodEnd(sub);
        if (!end) { report.skipped++; continue; }
        const nextDate = CAL.dateOfUnixET(end);
        const lead = daysBetween(today, nextDate);
        if (lead < 0 || lead > 8) { report.skipped++; continue; }                            // only the week before the next 1st
        const { y, m } = CAL.parts(nextDate);
        const flag = 'credit_' + nextDate.slice(0, 7).replace('-', '_');
        if (sub.metadata && sub.metadata[flag]) { report.skipped++; continue; }
        const f = CAL.monthFactor(y, m);
        const start = sub.metadata && /^\d{4}-\d{2}-\d{2}$/.test(sub.metadata.start || '') ? sub.metadata.start : null;   // a start inside this month: only the days from it
        const charge = CAL.firstChargeCents(price.unit_amount, nextDate, start);
        if (f.factor >= 1 && charge >= price.unit_amount) { report.skipped++; continue; }
        const programShort = (() => { for (const p of CAT.PROGRAMS) if (p.plans.some((x) => x.lookup === price.lookup_key)) return p.short; return 'program'; })();
        let notice = null;
        if (f.factor === 0) {
          // Pause through this one month only (resume an hour before the next 1st's invoices); the next month is judged on its own the following week.
          const resumesAt = CAL.unixET(CAL.nextFirst(nextDate), 5, 0);
          await stripe.subscriptions.update(sub.id, { pause_collection: { behavior: 'void', resumes_at: resumesAt }, metadata: { [flag]: 'paused' } }, { idempotencyKey: `pause_${sub.id}_${nextDate.slice(0, 7)}` });
          report.paused.push({ subscription: sub.id, month: nextDate.slice(0, 7), resumes: CAL.dateOfUnixET(resumesAt) });
          log(`paused ${sub.id} for ${nextDate.slice(0, 7)}, resumes ${CAL.dateOfUnixET(resumesAt)}`);
          notice = breakMonthNotice(programShort, price.unit_amount, y, m);
        } else {
          const credit = price.unit_amount - charge;
          if (credit <= 0) { report.skipped++; continue; }
          const breaks = CAL.cutsIn(y, m).map((b) => b.label).join(' + ');
          const from = start && CAL.parts(start).y === y && CAL.parts(start).m === m ? CAL.parts(start).d : 1;
          const lateStart = from > 1 && CAL.ymd(y, m, from) > CAL.firstTrainingDay(CAL.ymd(y, m, 1));
          const lf = lateStart ? from : 1; const days = f.factor < 1 ? `${CAL.billDaysIn(y, m, lf)} of ${f.weekdays} weekdays` : `${CAL.daysInMonth(y, m) - lf + 1} of ${CAL.daysInMonth(y, m)} days`;
          const description = lateStart
            ? `Start credit — ${CAL.MONTHS_LONG[m]}: ${days} from ${CAL.MONTHS[m]} ${from}${breaks ? ' (' + breaks.toLowerCase() + ' off)' : ''}`
            : `${breaks} credit — ${CAL.MONTHS_LONG[m]}: ${days}`;
          const ii = await stripe.invoiceItems.create({ customer: S.customerId(sub.customer), subscription: sub.id, amount: -credit, currency: 'usd', description, metadata: { kind: 'break_credit', month: nextDate.slice(0, 7), subscription: sub.id, player: (sub.metadata && sub.metadata.player) || '' } }, { idempotencyKey: `credit_${sub.id}_${nextDate.slice(0, 7)}` });
          await stripe.subscriptions.update(sub.id, { metadata: { [flag]: ii.id } });
          report.credited.push({ subscription: sub.id, month: nextDate.slice(0, 7), credit, item: ii.id });
          log(`credit ${sub.id} ${nextDate.slice(0, 7)} -$${credit / 100} (${description})`);
          notice = lateStart
            ? `${CAL.MONTHS_LONG[m]} tuition for the ${programShort} program is prorated from your start (${CAL.MONTHS[m]} ${from}): ${days} = $${charge / 100} instead of $${price.unit_amount / 100}, charged on ${CAL.MONTHS[m]} 1. The credit shows on the invoice.`
            : breakMonthNotice(programShort, price.unit_amount, y, m);
        }
        if (ctx.db && notice) {
          const fam = await phoneOf(stripe, S.customerId(sub.customer));
          const p = await ROSTER.findBySubscription(ctx.db, sub.id);
          const told = await ROSTER.tell(ctx.db, 'break', p, { phone: fam.phone, notice, player: sub.metadata && sub.metadata.player });
          if (told.family) report.told++;
        }
      } catch (e) { report.errors.push({ subscription: sub.id, error: e.message }); log(`error ${sub.id}: ${e.message}`); }
    }
  }
  return report;
}

async function applyLatePolicy(stripe, today, log, ctx) {
  today = today || CAL.todayET(); log = log || (() => {}); ctx = ctx || {};
  const report = { checked: 0, failed: [], lateFees: [], holds: [], cancelled: [], errors: [] };
  for await (const inv of stripe.invoices.list({ status: 'open', limit: 100 })) {
    report.checked++;
    try {
      const subId = S.invoiceSubscription(inv);
      if (!subId) continue;                                                                   // one-off invoices (late fees, drop-ins) have their own retries
      if (ctx.onlySub && subId !== ctx.onlySub) continue;                                     // a test tool runs one test plan only (Dec 17, 2026)
      if (inv.metadata && inv.metadata.kind === 'late_fee') continue;
      if (!['subscription_cycle', 'subscription_create', 'subscription_update'].includes(inv.billing_reason)) continue;
      if ((inv.amount_due || 0) <= 0) continue;
      const created = CAL.dateOfUnixET(inv.created);
      let age = daysBetween(created, today);                                                // 0 on the 1st, 5 on the 6th, 9 on the 10th, 14 on the 15th
      const monthName = CAL.MONTHS_LONG[CAL.parts(created).m];
      const customer = S.customerId(inv.customer);
      const meta = inv.metadata || {};
      /* The staff test plan ($3 every 3 days) runs the same steps on a short clock and a $1 fee, so the whole chain can be tested in a week
         without a $50 charge: notice the day after, $1 fee on day 2, hold on day 3, cancelled on day 5 (Antonio, Dec 15, 2026). */
      const subMeta = ((inv.parent || {}).subscription_details || {}).metadata || (inv.subscription_details || {}).metadata || {};
      const staffTest = subMeta.program === 'tester' || ((inv.lines || {}).data || []).some((l) => /Tester Program/i.test(String(l.description || '')));
      /* Tester Monthly (plan 'mo', Dec 16, 2026) is tested as a real monthly plan: the real dates, and only the fee stays at $1. */
      const realDates = { feeAge: LATE.late_fee_day - 1, holdAge: LATE.suspend_day - 1, removeAge: LATE.remove_day - 1 };
      const P = staffTest && /^mo/.test(String(subMeta.plan || '')) ? Object.assign({ fee: 1 }, realDates) : staffTest ? { fee: 1, feeAge: 2, holdAge: 3, removeAge: 5 } : Object.assign({ fee: LATE.late_fee_usd }, realDates);
      /* Test tool (Dec 17, 2026): "the day-5 check now" / "the day-10 check now" on a Tester plan. The age is set to the step asked for, on
         staff test plans only; a real family's invoice is never touched by it. */
      if (ctx.simStep) { if (!staffTest || !ctx.onlySub) continue; age = ctx.simStep === 'hold' ? P.holdAge : ctx.simStep === 'notice' ? 1 : P.feeAge; }   // 'notice' (Dec 18, 2026): the day-after notice, right after a test renewal that stayed unpaid
      const family = ctx.db ? await phoneOf(stripe, customer) : null;
      const player = ctx.db ? await ROSTER.findBySubscription(ctx.db, subId) : null;
      const words = { phone: family ? family.phone : '', month: monthName, cents: inv.amount_due, url: inv.hosted_invoice_url || '', player: meta.player || '' };
      if (age >= 1 && !meta.failed_notice) {
        // the 2nd: the 1st's charge did not go through (Stripe keeps retrying the card on its own)
        if (ctx.db) await ROSTER.tell(ctx.db, 'failed', player, words);
        /* The parent is told by e-mail and behind the bell too (App Testing, Dec 19, 2026: an unpaid test invoice brought no e-mail).
           Until now the family only got a text, which needs texts switched on and a phone on the Stripe customer. */
        if (ctx.db && family && family.email) { try { await (ctx.tellFamily || tellFamilyOf(ctx.db))(family.email, failedWords({ parent: family.name, player: (player && player.data && player.data.name) || meta.player || '', program: (player && player.data && player.data.enroll && player.data.enroll.programShort) || '', month: monthName, cents: inv.amount_due, url: inv.hosted_invoice_url || '' })); } catch (e) { log(`failed-payment e-mail not sent ${inv.id}: ${e.message}`); } }
        await stripe.invoices.update(inv.id, { metadata: { failed_notice: today } });
        report.failed.push({ invoice: inv.id, customer });
        log(`payment failed notice ${inv.id} (${monthName})`);
      }
      /* No late fee (owners, Dec 18, 2026: "Remove the 5-day late fee completely"): with late_fee_usd at 0 nothing is added on the 6th,
         for a family or for a test plan. The notice, the hold on the 10th and the release on the 15th stay. */
      if (LATE.late_fee_usd > 0 && age >= P.feeAge && !meta.late_fee) {
        /* One late fee a month for a family (brief c-3, Dec 17, 2026): with two children unpaid, the fee is charged once. The family's
           Stripe customer remembers the month's fee; the second unpaid invoice is tied to the same fee and nothing more is charged.
           The 3-day staff test plan keeps one fee per invoice, so the chain can be tested again and again. */
        const once = !(staffTest && !/^mo/.test(String(subMeta.plan || ''))); const feeKey = 'late_fee_' + created.slice(0, 7).replace('-', '_');
        let had = '';
        if (once) { try { const c = await stripe.customers.retrieve(customer); had = String(((c && c.metadata) || {})[feeKey] || ''); } catch (e) { had = ''; } }
        if (had) {
          await stripe.invoices.update(inv.id, { metadata: { late_fee: had, late_fee_on: today, late_fee_shared: 'true' } });
          log(`late fee for ${inv.id} (${monthName}): the family already has this month's fee ${had}`);
        } else {
          const fee = await stripe.invoices.create({ customer, collection_method: 'charge_automatically', auto_advance: true, pending_invoice_items_behavior: 'exclude', description: `Late fee — ${monthName} tuition`, metadata: { kind: 'late_fee', for_invoice: inv.id, player: meta.player || '' } }, { idempotencyKey: `latefee_inv_${inv.id}` });
          await stripe.invoiceItems.create({ customer, invoice: fee.id, amount: P.fee * 100, currency: 'usd', description: staffTest ? 'Late fee — staff test plan unpaid' : `Late fee — ${monthName} tuition unpaid after the ${LATE.grace_until_day}th`, metadata: { kind: 'late_fee', for_invoice: inv.id } }, { idempotencyKey: `latefee_item_${inv.id}` });
          await stripe.invoices.finalizeInvoice(fee.id);
          try { await stripe.invoices.pay(fee.id); } catch (e) { log(`late fee ${fee.id} not collected yet: ${e.message}`); }
          await stripe.invoices.update(inv.id, { metadata: { late_fee: fee.id, late_fee_on: today } });
          report.lateFees.push({ invoice: inv.id, fee: fee.id, customer });
          log(`late fee ${fee.id} for ${inv.id} (${monthName})`);
          if (ctx.db) await ROSTER.tell(ctx.db, 'late_fee', player, words);
      
          if (once) { try { await stripe.customers.update(customer, { metadata: { [feeKey]: fee.id } }); } catch (e) { log(`late fee month mark failed for ${customer}: ${e.message}`); } }
        }
      }
      /* No automatic pause and no automatic release (owners, Dec 18, 2026): the family and the front desk are told that the payment did not
         go through, and a person takes it from there. Both steps stay in the code behind auto_hold / auto_release in the rule file. */
      if (LATE.auto_hold === true && age >= P.holdAge && !meta.hold) {
        await stripe.subscriptions.update(subId, { metadata: { hold: 'true', hold_since: today, hold_invoice: inv.id } });
        await stripe.invoices.update(inv.id, { metadata: { hold: today } });
        report.holds.push({ invoice: inv.id, subscription: subId });
        log(`hold ${subId} (${inv.id} unpaid since ${created})`);
        if (ctx.db) { const p = await ROSTER.setPlan(ctx.db, subId, { hold: true, holdReason: 'unpaid', holdSince: today, holdInvoice: inv.id, invoiceUrl: inv.hosted_invoice_url || '' }, { log }); await ROSTER.tell(ctx.db, 'hold', p || player, Object.assign({ reason: 'unpaid' }, words)); }
      }
      if (LATE.auto_release === true && age >= P.removeAge && !meta.cancelled) {
        await stripe.subscriptions.cancel(subId, { cancellation_details: { comment: `Unpaid ${monthName} tuition after the ${LATE.remove_day}th — spot released.` } });
        await stripe.invoices.update(inv.id, { metadata: { cancelled: today } });
        report.cancelled.push({ invoice: inv.id, subscription: subId });
        log(`cancelled ${subId} (${inv.id} unpaid since ${created})`);
        if (ctx.db) { const p = await ROSTER.setPlan(ctx.db, subId, { status: 'canceled', hold: false, endsOn: today, cancelledReason: 'unpaid' }, { log }); await ROSTER.tell(ctx.db, 'cancelled', p || player, Object.assign({ reason: 'unpaid' }, words)); }
      }
    } catch (e) { report.errors.push({ invoice: inv.id, error: e.message }); log(`error ${inv.id}: ${e.message}`); }
  }
  return report;
}

/* 3. A hold put on for an unpaid invoice comes off the morning after the invoice is paid (a staff hold has no invoice and stays until released by hand). */
async function releaseHolds(stripe, today, log, ctx) {
  today = today || CAL.todayET(); log = log || (() => {}); ctx = ctx || {};
  const report = { checked: 0, released: [], errors: [] };
  for (const status of ['active', 'past_due', 'trialing']) {
    for await (const sub of stripe.subscriptions.list({ status, limit: 100 })) {
      const m = sub.metadata || {};
      if (m.hold !== 'true' || !m.hold_invoice) continue;
      report.checked++;
      try {
        const inv = await stripe.invoices.retrieve(m.hold_invoice);
        if (!inv || inv.status === 'open' || inv.status === 'draft') continue;
        await stripe.subscriptions.update(sub.id, { metadata: { hold: '', hold_since: '', hold_invoice: '', hold_released: today } });
        report.released.push({ subscription: sub.id, invoice: inv.id });
        log(`hold released ${sub.id} (${inv.id} ${inv.status})`);
        if (ctx.db) {
          const p = await ROSTER.setPlan(ctx.db, sub.id, { hold: false, holdReason: '', holdSince: '', holdInvoice: '', invoiceUrl: '' }, { log });
          const fam = await phoneOf(stripe, S.customerId(sub.customer));
          await ROSTER.tell(ctx.db, 'released', p, { phone: fam.phone, month: CAL.MONTHS_LONG[CAL.parts(CAL.dateOfUnixET(inv.created)).m], player: m.player || '' });
        }
      } catch (e) { report.errors.push({ subscription: sub.id, error: e.message }); log(`error ${sub.id}: ${e.message}`); }
    }
  }
  return report;
}

/* The family notices for an upcoming break month — the words the engine texts (and staff can copy) ahead of the 1st. */
function breakMonthNotice(programShort, priceCents, y, m) {
  const f = CAL.monthFactor(y, m); if (f.factor >= 1) return null;
  const breaks = CAL.cutsIn(y, m);
  const charge = CAL.monthChargeCents(priceCents, y, m, 1);
  const camps = breaks.map((b) => b.camps || b.camp).filter(Boolean).join(', ');
  if (f.factor === 0) return `${CAL.MONTHS_LONG[m]} has no regular training (${breaks.map((b) => b.label).join(', ')}) — there is no tuition charge on ${CAL.MONTHS[m]} 1. ${camps ? camps.charAt(0).toUpperCase() + camps.slice(1) + ' are booked separately.' : ''}`.trim();
  return `Heads-up for ${CAL.MONTHS_LONG[m]}: ${breaks.map((b) => b.label + ' (' + b.from.slice(5).replace('-', '/') + '–' + b.to.slice(5).replace('-', '/') + ')').join(' and ')} ${breaks.length > 1 ? 'are' : 'is'} not part of the ${programShort} program, so the ${CAL.MONTHS[m]} 1 charge is prorated: ${f.trainingDays} of ${f.weekdays} weekdays = $${charge / 100} instead of $${priceCents / 100}. The credit shows on the invoice. ${!camps ? '' : breaks.some((b) => Array.isArray(b.prorated_in)) ? 'Want to train during the break? Sign up for the ' + camps.replace(/ \(sold separately\)/g, '') + ' in the app.' : 'Want to train that week? ' + camps.charAt(0).toUpperCase() + camps.slice(1) + ' are booked separately.'}`.trim();
}

/* The money of the staff test comes back (owner, Dec 16, 2026: "for everything that we charge, do the refund just so we don't send
   all the money out"). Every paid charge of the test family that is not refunded yet is refunded in full: each night with the
   billing run, and when an owner presses "Refund test charges" in Admin. Only a customer whose e-mail is on TEST_EMAILS is ever
   touched: a real family cannot be refunded from here. Stripe keeps its own fee on each charge (it never returns it).
   `dry` lists what would be refunded without refunding. */
const TEST_EMAILS = ['testfamily@proworldacademy.com'];
async function refundTestCharges(stripe, opts) {
  const dry = !!(opts && opts.dry); const by = (opts && opts.by) || 'nightly'; const log = (opts && opts.log) || (() => {});
  const out = { customers: 0, found: [], refunded: [], errors: [], cents: 0 };
  for (const email of TEST_EMAILS) {
    let custs = []; try { custs = (await stripe.customers.list({ email, limit: 20 })).data || []; } catch (e) { out.errors.push({ email, message: e.message }); continue; }
    for (const c of custs) {
      if (String(c.email || '').toLowerCase() !== email) continue;                     // the list is by e-mail; checked again all the same
      out.customers++;
      let charges = []; try { charges = (await stripe.charges.list({ customer: c.id, limit: 100 })).data || []; } catch (e) { out.errors.push({ customer: c.id, message: e.message }); continue; }
      for (const ch of charges) {
        const left = (ch.amount || 0) - (ch.amount_refunded || 0);
        if (ch.status !== 'succeeded' || ch.refunded || left <= 0 || ch.disputed) continue;
        const row = { id: ch.id, cents: left, description: String(ch.description || '').slice(0, 120), created: ch.created };
        out.found.push(row); if (dry) { out.cents += left; continue; }
        try { await stripe.refunds.create({ charge: ch.id, amount: left, reason: 'requested_by_customer', metadata: { kind: 'test_refund', by, source: 'proworld-backend' } }, { idempotencyKey: 'testrefund_' + ch.id + '_' + left });
          out.refunded.push(row); out.cents += left; log(`test refund ${ch.id}: $${(left / 100).toFixed(2)}`); }
        catch (e) { out.errors.push({ charge: ch.id, message: e.message }); }
      }
    }
  }
  return out;
}

module.exports = { LATE, failedWords, tellFamilyOf, refundTestCharges, TEST_EMAILS, convertPaidEnrollments, applyBreakCredits, applyLatePolicy, releaseHolds, breakMonthNotice, daysBetween };
