/* A family's "Cancel the plan" request, approved (App Testing, Dec 18, 2026, row 267: approving it marked the request approved but the
   plan went on until "Cancel at month end" was also pressed in Players & billing; owner: "one approval must do both").

   Approving the request now ends the plan itself, with the same step that button uses: the plan stops at the end of the time
   already paid (cancel at period end), the player record gets the last day, the coaches and the desk are told. Nothing is charged
   and nothing is refunded here.

   It does NOT end the plan, and says so, when
   · the player has no plan at Stripe (a family still on Play by Point): Admin makes the change by hand;
   · the family asked for a LATER last month than the one already paid ("Cancel before February" asked in December): ending it
     now would take away a month they want. Admin ends it during that month.  */
'use strict';
const S = require('./stripe');
const CAL = require('./calendar');

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/* "Cancel before January 2027" → "2027-01": the first month the family does not want to be charged */
function askedMonth(when) { const m = /([A-Za-z]+)\s+(\d{4})/.exec(String(when || '')); if (!m) return null; const i = MONTHS.indexOf(m[1].toLowerCase()); return i < 0 ? null : `${m[2]}-${String(i + 1).padStart(2, '0')}`; }
const prevMonth = (ym) => { const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
const nice = (iso) => { try { return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (e) { return iso; } };
const intervalOf = (sub) => { const it = sub.items && sub.items.data && sub.items.data[0]; const r = it && (it.price || it.plan || {}).recurring; return (r && r.interval) || (it && it.plan && it.plan.interval) || 'month'; };

/* → { ended, endsOn, already?, why?: 'none' | 'noplan' | 'later', asked? } */
async function endPlan(stripe, db, who, r, deps) {
  deps = deps || {}; r = r || {};
  if (r.kind !== 'cancel' || !r.player) return { ended: false, why: 'none' };
  let en = {}; try { const d = await db.doc('players/' + r.player).get(); en = (d.exists && (d.data() || {}).enroll) || {}; } catch (e) { en = {}; }
  const id = String(en.subscription || ''); if (!/^sub_/.test(id) || !stripe) return { ended: false, why: 'noplan' };
  let sub; try { sub = await stripe.subscriptions.retrieve(id); } catch (e) { return { ended: false, why: 'noplan' }; }
  if (!sub || ['canceled', 'incomplete_expired'].includes(sub.status)) return { ended: true, already: true, endsOn: en.endsOn || null };
  const end0 = S.periodEnd(sub); const endsOn0 = end0 ? CAL.dateOfUnixET(end0) : null;
  if (sub.cancel_at_period_end) return { ended: true, already: true, endsOn: endsOn0 };
  const asked = askedMonth(r.when);
  if (asked && endsOn0) { const endM = endsOn0.slice(0, 7); const whole = ['month', 'year'].includes(intervalOf(sub)); if (!(whole ? endM >= asked : endM >= prevMonth(asked))) return { ended: false, why: 'later', asked, endsOn: endsOn0 }; }
  sub = await stripe.subscriptions.update(id, { cancel_at_period_end: true, metadata: { cancel_by: who.email } });
  const end = S.periodEnd(sub); const endsOn = end ? CAL.dateOfUnixET(end) : endsOn0;
  let p = null; if (deps.setPlan) { try { p = await deps.setPlan(id, { endsOn, cancelledReason: 'family', cancelledBy: who.email }); } catch (e) { p = null; } }
  if (deps.tell) { try { await deps.tell(p, sub, endsOn); } catch (e) { /* the plan is ended either way */ } }
  return { ended: true, endsOn, subscription: id };
}

module.exports = { endPlan, askedMonth, nice };
