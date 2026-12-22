/* F-162 / R-035 (Dec 22, 2026): the QuickBooks fields on every charge. */
const test = require('node:test');
const assert = require('node:assert/strict');
const QB = require('../lib/qb');
const CAT = require('../lib/catalog');

test('the six field names, and a class for every program on sale', () => {
  assert.deepEqual(QB.FIELDS, ['qb_class', 'qb_item', 'revenue_type', 'service_month', 'child_name', 'coach_id']);
  for (const p of CAT.PROGRAMS) assert.ok(QB.classOfProgram(p), p.id + ' has a class');
  assert.equal(QB.classOfProgram(CAT.program('itf')), 'Full Time'); assert.equal(QB.classOfProgram(CAT.program('u10path')), 'U8');
  assert.equal(QB.classOfProgram(CAT.program('u10adv')), 'U10'); assert.equal(QB.classOfProgram(CAT.program('tots')), 'U4');
});
test('a private carries the coach, a court rental and a pack do not; a start month is its own revenue type', () => {
  const l = QB.forLesson({ item: 'Private · 60 min', when: '2027-01-12', child: 'Leo Marlowe', coach: 'testcoach' });
  assert.deepEqual(l, { qb_class: 'Private lessons', qb_item: 'Private · 60 min', revenue_type: 'private_lesson', service_month: '2027-01', child_name: 'Leo Marlowe', coach_id: 'testcoach' });
  const c = QB.forCourt({ court: 'Court 3', when: '2026-12-24', child: 'Daniel Marlowe' });
  assert.deepEqual(c, { qb_class: 'Court rentals', qb_item: 'Court rental · Court 3', revenue_type: 'court_rental', service_month: '2026-12', child_name: 'Daniel Marlowe', sales_tax: 'included' });
  assert.equal(QB.forPlan(CAT.program('afterschool'), CAT.program('afterschool').plans[0], { start: '2027-01-18', child: 'x', firstMonth: true }).revenue_type, 'tuition_start_month');
  const cart = QB.forLines([CAT.oneTimeLines().afterschool_2027_dropin, CAT.oneTimeLines().afterschool_2027_flex10], { when: '2026-12-22', child: 'Sam' });
  assert.equal(cart.qb_class, 'Afterschool'); assert.equal(cart.revenue_type, 'mixed');
  for (const v of Object.values(l).concat(Object.values(c))) assert.ok(String(v).length <= 500);
});
