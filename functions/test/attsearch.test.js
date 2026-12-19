/* Admin, Attendance, "+" (Add player): a child on the Tester Program must be findable in every session,
   so App Testing can add a test child as a walk-in (Changelog row 357, Dec 19, 2026). Real players are unchanged:
   a tennis player is offered in tennis sessions only, a soccer player in soccer sessions only. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');

function load() {
  const m = html.match(/function sportFits\(p,kind\)\{.*\}\n/);
  assert.ok(m, 'sportFits is in the Admin page');
  const sports = { u10: 'Tennis', soccer: 'Soccer', fit: 'Fitness', tester: 'Staff test' };
  const PROG = (id) => (sports[id] ? { sport: sports[id] } : undefined);
  return new Function('PROG', m[0] + '; return sportFits;')(PROG);
}

test('a Tester Program child fits a tennis session and a soccer session', () => {
  const f = load();
  assert.strictEqual(f({ program: 'tester' }, 'tennis'), true);
  assert.strictEqual(f({ program: 'tester' }, 'soccer'), true);
});

test('real players are offered as before: by their own sport only', () => {
  const f = load();
  assert.strictEqual(f({ program: 'u10' }, 'tennis'), true);
  assert.strictEqual(f({ program: 'u10' }, 'soccer'), false);
  assert.strictEqual(f({ program: 'soccer' }, 'soccer'), true);
  assert.strictEqual(f({ program: 'soccer' }, 'tennis'), false);
  assert.strictEqual(f({ program: 'fit' }, 'tennis'), false);
  assert.strictEqual(f({}, 'tennis'), true);
  assert.strictEqual(f({}, 'soccer'), false);
});

test('the Add player list uses it', () => {
  assert.ok(html.includes("p.status!=='tryout'&&sportFits(p,sess.kind)"));
});
