/* QuickBooks fields on every charge (F-162 / R-035, Lorenzo, Dec 22, 2026: "clean structured metadata … so Receivables/QuickBooks can
   map payouts cleanly from Day 1").

   Six fields, the same names everywhere the engine makes a Stripe PaymentIntent, Checkout session, Invoice or Subscription:

     qb_class       the QuickBooks class: Full Time · Afterschool · U10 · U8 · U4 (three separate classes: Antonio and Lorenzo, Dec 22, 2026, "keep them all always all separate") · Fitness · Soccer · Camps · Private lessons · Court rentals · Test
     qb_item        the thing sold, in words: 'Afterschool · 3 Days per week', 'Afterschool · 10 FLEX Sessions | Tennis Only', 'Court rental'
     revenue_type   one word from REVENUE below (tuition_monthly, tuition_start_month, tuition_semester, tuition_weekly, session_pack,
                    drop_in, camp, private_lesson, lesson_package, court_rental, membership, late_fee, mixed)
     service_month  YYYY-MM the money is for: the first month of a plan, the month a pack / lesson / court / camp is in.
                    A monthly renewal carries the subscription's fields; ITS month is the invoice's own period (Stripe: period_start).
     child_name     the player
     coach_id       the coach of a private lesson (the coach's key in the app); absent on everything else

   Nothing here changes an amount. Court rental: the $20 an hour INCLUDES sales tax (Antonio, Dec 22, 2026: "bake the taxes inside of that.
   Just make it 20 clean"). The renter pays the round price; a court rental carries sales_tax: 'included' so the books take the tax out of it.
   Nothing else carries tax. */
const CAT = require('./catalog');

const REVENUE = { program: 'tuition_monthly', first_month: 'tuition_start_month', semester: 'tuition_semester', weekly: 'tuition_weekly', pack: 'session_pack', dropin: 'drop_in',
  camp: 'camp', lesson: 'private_lesson', lesson_package: 'lesson_package', court: 'court_rental', 'court-rental': 'court_rental', membership: 'membership', late_fee: 'late_fee', trial: 'trial' };
const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n || 200);
const month = (d) => { const m = /^(\d{4}-\d{2})/.exec(String(d || '')); return m ? m[1] : ''; };
function classOfProgram(p) { if (!p) return ''; if (p.qbo) return p.qbo; return CAT.display(p.short || p.name || ''); }
const out = (cls, item, type, when, child, coach) => { const o = { qb_class: clean(cls, 60), qb_item: clean(item, 200), revenue_type: type || '', service_month: month(when), child_name: clean(child, 80) }; if (coach) o.coach_id = clean(coach, 80); return o; };

/* a monthly plan (and its start-month charge): prog and plan from the catalog; start = the first day */
function forPlan(prog, plan, o) {
  o = o || {};
  return out(classOfProgram(prog), CAT.display(prog.short || prog.name) + ' · ' + (o.label || (plan && plan.label) || 'Custom plan'), o.firstMonth ? REVENUE.first_month : REVENUE.program, o.start, o.child);
}
/* one or more one-time lines (CAT.oneTimeLines() entries): a pack, a week, a single session, a semester, a camp option, a lesson package, a court */
function forLines(lines, o) {
  o = o || {}; const ls = (lines || []).filter(Boolean);
  if (!ls.length) return out('', '', '', o.when, o.child, o.coach);
  const classes = [...new Set(ls.map((l) => l.qbo || classOfProgram(l.program ? CAT.program(l.program) : null) || ''))].filter(Boolean);
  const types = [...new Set(ls.map((l) => REVENUE[l.kind] || l.kind || ''))].filter(Boolean);
  return out(classes.length === 1 ? classes[0] : classes.join(' + '), ls.map((l) => CAT.display(l.label)).join(' + '), types.length === 1 ? types[0] : 'mixed', o.when, o.child, o.coach);
}
const forCourt = (o) => Object.assign(out('Court rentals', 'Court rental' + (o && o.court ? ' · ' + o.court : ''), REVENUE.court, o && o.when, o && o.child), { sales_tax: 'included' });
const forLesson = (o) => out((o && o.cls) || 'Private lessons', (o && o.item) || 'Private lesson', REVENUE.lesson, o && o.when, o && o.child, o && o.coach);
const forLateFee = (o) => out((o && o.cls) || '', 'Late fee', REVENUE.late_fee, o && o.when, o && o.child);

const FIELDS = ['qb_class', 'qb_item', 'revenue_type', 'service_month', 'child_name', 'coach_id'];
module.exports = { FIELDS, REVENUE, forPlan, forLines, forCourt, forLesson, forLateFee, classOfProgram };
