'use strict';
/* R-013 (Plan, Section 1), step 3 of 3: an approved named discount goes on the player's monthly plan, so the invoice carries it.
   The register (lib/discounts.js) stays a record. THIS file is the only place where a named discount changes what a family pays,
   and only when an OWNER presses "Put it on the plan" on a line that is approved and still running.

   What it does: one coupon for that line (a fixed amount off, in dollars, for exactly the charges on the 1st that fall before
   the line's end date), put on the player's own plan. The invoice then shows the discount under its name. Nothing is charged or
   refunded today; the lower amount starts with the next charge on the 1st and stops by itself after the last one.

   It refuses, in plain words, whenever the result would not be exactly what the register's preview says:
   - the line is not approved, is ended, or is past its end date;
   - the player has no monthly plan in the app, or the plan is ending, or it is not a once-a-month plan charged on the 1st;
   - the plan's price is not the one the roster shows (the preview was worked out from the roster);
   - the plan already carries a discount (for example the sibling discount): two discounts on one plan are an owner's decision;
   - today is the 1st (the charge of the day may already have gone out; from the 2nd the count of charges is exact).
   Ending a line that is on a plan takes the discount off the plan first; if that fails, the line is not ended. */
const S = require('./stripe');
const CAL = require('./calendar');
const D = require('./discounts');

const money = (n) => '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));
const idsOf = (sub) => (Array.isArray(sub && sub.discounts) ? sub.discounts : []).map((x) => (typeof x === 'string' ? x : (x && x.id) || '')).filter(Boolean);
const hasDiscount = (sub) => idsOf(sub).length > 0 || !!(sub && sub.discount);

/* pure: may this plan take the line, and what goes on it. Throws the reason in plain words. */
function check(d, player, sub, today) {
  if (!d || d.status !== 'approved') throw S.err(400, 'approved', 'Only a discount an owner approved goes on a plan.');
  if (d.applied && d.applied.coupon) throw S.err(400, 'applied', 'This discount is already on the plan.');
  if (!d.ends || d.ends < today) throw S.err(400, 'ended', 'This discount is past its end date.');
  const en = (player && player.enroll) || {};
  if (!en.subscription || !sub) throw S.err(400, 'plan', 'This player has no monthly plan in the app yet, so there is no invoice to put it on.');
  if (sub.status !== 'active') throw S.err(400, 'plan', 'The plan is not active.');
  if (sub.cancel_at_period_end || sub.cancel_at) throw S.err(400, 'plan', 'The plan is set to end, so there is no next charge to lower.');
  const items = (sub.items && sub.items.data) || [];
  if (items.length !== 1) throw S.err(400, 'plan', 'The plan has more than one line. Admin sets this one by hand.');
  const price = items[0].price || {}; const rec = price.recurring || {};
  if (rec.interval !== 'month' || (rec.interval_count || 1) !== 1) throw S.err(400, 'plan', 'This is not a once-a-month plan.');
  const next = items[0].current_period_end || sub.current_period_end;
  if (!next || CAL.dateOfUnixET(next).slice(8, 10) !== '01') throw S.err(400, 'plan', 'This plan is not charged on the 1st of the month.');
  if (today.slice(8, 10) === '01') throw S.err(400, 'first', 'Not on the 1st: the charge of today may already have gone out. Put it on the plan from tomorrow.');
  const monthly = Number(en.monthly) || 0;
  if (!(monthly > 0) || Math.round(monthly * 100) !== Number(price.unit_amount)) throw S.err(400, 'price', 'The price of the plan is not the one the roster shows. Admin checks the plan first.');
  if (hasDiscount(sub)) throw S.err(400, 'two', 'This plan already carries a discount (for example the sibling discount). Two discounts on one plan are an owner\'s decision: tell Admin which one stays.');
  const line = D.invoiceLine(d, monthly, today);
  if (!line.ok) throw S.err(400, 'line', line.text || 'This discount cannot go on an invoice.');
  return line;
}

/* an owner puts an approved line on the player's plan */
async function apply(db, stripe, who, body, today, now) {
  if (!who || who.owner !== true) throw S.err(403, 'owner', 'Only an owner puts a discount on a plan.');
  const id = S.clean(body && body.id, 60); const ref = db.doc('discounts/' + id); const snap = id ? await ref.get() : null;
  if (!snap || !snap.exists) throw S.err(404, 'discount', 'That line is not in the register.');
  const d = snap.data() || {};
  const ps = d.player ? await db.doc('players/' + d.player).get() : null; const player = ps && ps.exists ? ps.data() || {} : null;
  const subId = player && player.enroll && player.enroll.subscription;
  let sub = null; if (subId) { try { sub = await stripe.subscriptions.retrieve(subId); } catch (e) { throw S.err(502, 'stripe', 'The plan could not be read. Nothing was changed.'); } }
  const line = check(d, player, sub, today);
  const cents = Math.round(line.off * 100);
  let coupon;
  try {
    coupon = await stripe.coupons.create({ amount_off: cents, currency: 'usd', duration: 'repeating', duration_in_months: line.charges, max_redemptions: 1, name: S.clean(d.name, 40) || 'Discount',
      metadata: { kind: 'named', discount: id, player: d.player || '', source: 'proworld-backend' } });
  } catch (e) { throw S.err(502, 'stripe', 'Stripe did not accept the discount. Nothing was changed.'); }
  let after;
  try { after = await stripe.subscriptions.update(subId, { discounts: [{ coupon: coupon.id }], proration_behavior: 'none', metadata: { named_discount: id } }); }
  catch (e) { throw S.err(502, 'stripe', 'The discount could not be put on the plan. Nothing was changed for the family.'); }
  const at = now || Date.now(); const ids = idsOf(after);
  const applied = { coupon: coupon.id, discount: ids.length === 1 ? ids[0] : '', subscription: subId, off: line.off, pays: line.pays, charges: line.charges, first: line.first, last: line.last, by: who.email || '', byName: who.name || who.email || '', at };
  await ref.set({ applied, updatedAt: at }, { merge: true });
  return { ok: true, id, player: d.player || '', name: d.playerName || '', off: line.off, pays: line.pays, charges: line.charges, first: line.first, last: line.last,
    text: `On the plan. ${d.name || 'Discount'}, ${money(line.off)} off: ${money(line.pays)} a month for ${line.charges} charge${line.charges === 1 ? '' : 's'}, from ${CAL.MONTHS[Number(line.first.slice(5, 7)) - 1]} 1.` };
}

/* before a line that is on a plan is ended: the discount comes off the plan. Does nothing for a line that never went on one.
   Returns { taken: true|false }. Throws when the plan could not be changed, so the line is not ended while the family still gets it. */
async function takeOff(db, stripe, who, body, now) {
  if (!who || who.owner !== true) throw S.err(403, 'owner', 'Only an owner ends a discount.');
  const id = S.clean(body && body.id, 60); const ref = db.doc('discounts/' + id); const snap = id ? await ref.get() : null;
  if (!snap || !snap.exists) return { taken: false };
  const d = snap.data() || {}; const a = d.applied;
  if (!a || !a.coupon || !a.subscription || a.removedAt) return { taken: false };
  let sub; try { sub = await stripe.subscriptions.retrieve(a.subscription, { expand: ['discounts'] }); } catch (e) { throw S.err(502, 'stripe', 'The plan could not be read, so the discount is still on it. Nothing was ended.'); }
  const list = Array.isArray(sub.discounts) ? sub.discounts : [];
  const couponOf = (x) => (x && typeof x === 'object' ? ((x.coupon && (x.coupon.id || x.coupon)) || (x.source && x.source.coupon && (x.source.coupon.id || x.source.coupon)) || '') : '');
  const mine = (x) => (typeof x === 'string' ? x === a.discount : (x.id === a.discount || couponOf(x) === a.coupon));
  const at = now || Date.now();
  if (sub.status === 'canceled' || !list.some(mine)) { await ref.set({ applied: Object.assign({}, a, { removedAt: at, removedNote: 'no longer on the plan' }), updatedAt: at }, { merge: true }); return { taken: false }; }
  const keep = list.filter((x) => !mine(x)).map((x) => ({ discount: typeof x === 'string' ? x : x.id }));
  try { await stripe.subscriptions.update(a.subscription, { discounts: keep.length ? keep : '', proration_behavior: 'none' }); }
  catch (e) { throw S.err(502, 'stripe', 'The discount could not be taken off the plan. Nothing was ended.'); }
  await ref.set({ applied: Object.assign({}, a, { removedAt: at, removedBy: who.email || '' }), updatedAt: at }, { merge: true });
  return { taken: true };
}

/* a line that is on a plan is not declined: it is ended, which takes it off the plan */
async function guardDecline(db, body) {
  if (!(body && body.ok === false)) return;
  const id = S.clean(body.id, 60); const snap = id ? await db.doc('discounts/' + id).get() : null; const a = snap && snap.exists ? (snap.data() || {}).applied : null;
  if (a && a.coupon && !a.removedAt) throw S.err(400, 'applied', 'This discount is on the plan. End it instead: that takes it off the plan.');
}

module.exports = { check, apply, takeOff, guardDecline };
