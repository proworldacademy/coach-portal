/* Test tools on Admin, Players & billing (Changelog rows 273 and 276, Dec 18, 2026): the engine keeps the day-5 late-fee check, the
   day-10 pause check, the credit reminder and the training-days switch for owners. The page drew those buttons for every login that
   may bill, so a front-desk tester tapped them and got "Owners only." A button is drawn only for a login the engine will answer. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
const engine = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

/* Dec 18, 2026 (owners, rows 293 and 296): no late fee and no automatic hold, so the day-5 and day-10 buttons are gone from the page; the reminder and the days switch stay for owners. */
const OWNER_TOOLS = [['test-remind', '/admin/test/credit-reminder'], ['test-days', '/admin/test/days']];
const DESK_TOOLS = [['test-renew', '/admin/test/renew'], ['test-fail', '/admin/test/fail']];
const gate = html.indexOf('${LIVE.owner?`<button class="btn xs ghost" data-live="test-remind"');
const gated = html.slice(gate, html.indexOf("`:''}", gate));

test('the owners-only test tools are drawn only for an owner', () => {
  assert.ok(gate > 0);
  for (const [btn] of OWNER_TOOLS) {
    assert.ok(gated.includes(`data-live="${btn}"`), btn);
    assert.equal(html.split(`data-live="${btn}"`).length - 1, 1, btn);
  }
});

test('the two renewal tools stay for every login that may bill', () => {
  for (const [btn] of DESK_TOOLS) { assert.ok(html.includes(`data-live="${btn}"`)); assert.ok(!gated.includes(`data-live="${btn}"`), btn); }
});

test('the page and the engine agree on who may use each tool', () => {
  for (const [, route] of OWNER_TOOLS) {
    const at = engine.indexOf(`route === 'POST ${route}'`); assert.ok(at > 0, route);
    assert.ok(engine.slice(at, at + 200).includes("if (!who.owner) throw S.err(403, 'owner', 'Owners only.')"), route);
  }
  const at = engine.indexOf("route === 'POST /admin/test/renew'");
  assert.ok(!engine.slice(at, at + 200).includes('who.owner'));
});
