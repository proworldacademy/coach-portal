/* Admin's tabs follow the side a person is on (Dec 17, 2026). The Test Admin login had the role Coach with Billing ticked: the menu
   offered Front desk and Players & billing, and both links landed on Attendance. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
const ROLES = new Function('return ' + /const ROLES=(\{.*?\}\});/.exec(html)[1])();
const maxRole = new Function('return ' + /function maxRole\(ctx\)\{.*?\n/.exec(html)[0])();
const can = (ctx, tab) => ROLES[maxRole(ctx)].tabs.includes(tab);

test('a coach with Billing ticked opens Front desk and Players & billing', () => {
  const ctx = { owner: false, admin: false, director: false, desk: true, rec: { role: 'coach' } };
  assert.strictEqual(maxRole(ctx), 'desk');
  assert.ok(can(ctx, 'players')); assert.ok(can(ctx, 'desk')); assert.ok(can(ctx, 'attendance'));
});
test('a coach without Billing keeps the three coach tabs', () => {
  const ctx = { owner: false, admin: false, director: false, desk: false, rec: { role: 'coach' } };
  assert.strictEqual(maxRole(ctx), 'coach');
  assert.deepStrictEqual(ROLES.coach.tabs, ['attendance', 'courts', 'privates']);
  assert.ok(!can(ctx, 'players')); assert.ok(!can(ctx, 'desk'));
});
test('nobody on the desk side reaches the owner-only tabs', () => {
  const ctx = { owner: false, admin: false, director: false, desk: true, rec: { role: 'coach' } };
  assert.ok(!can(ctx, 'books')); assert.ok(!can(ctx, 'payroll'));
});
test('administrators, owners, the front desk and directors are as before', () => {
  assert.strictEqual(maxRole({ admin: true, director: true, desk: true, rec: { role: 'admin' } }), 'owner');
  assert.strictEqual(maxRole({ owner: true, admin: true, director: true, desk: true, rec: { role: 'admin' } }), 'owner');
  assert.strictEqual(maxRole({ desk: true, rec: { role: 'desk' } }), 'desk');
  assert.strictEqual(maxRole({ director: true, desk: false, rec: { role: 'director' } }), 'director');
});
