'use strict';
/* Dec 30, 2026 (App Testing, Changelog row 596): on the enrollment page a required box left unticked is marked on the page,
   not only named in the message. The page's own validate() is run here against a small stand-in for the page. */
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const path = require('path');
const PAGE = fs.readFileSync(path.join(__dirname, '../../enroll/index.html'), 'utf8');
const SRC = PAGE.slice(PAGE.indexOf('function validate(){'), PAGE.indexOf('/* The card on file, in one tap'));
function page(e) {
  const labels = {}; const said = []; let scrolled = null;
  const label = (f) => labels[f] || (labels[f] = { f, err: false, classList: { toggle(c, on) { labels[f].err = !!on; }, remove() { labels[f].err = false; } }, scrollIntoView() { scrolled = f; } });
  const app = { querySelector(q) { const m = /^input\[data-f="(\w+)"\]$/.exec(q); if (m) return (m[1] === 'agree' || e.kind === 'monthly') ? { closest: () => label(m[1]) } : null; return { classList: { toggle() {} } }; } };
  const validate = new Function('e', '$', 'toast', 'CAT', SRC + '\nreturn validate;')(e, () => app, (t) => said.push(t), { camps: [] });
  return { validate, said, err: () => Object.keys(labels).filter((f) => labels[f].err).sort(), scrolled: () => scrolled };
}
const filled = (more) => Object.assign({ player: { first: 'Mia', last: 'Example', dob: '2017-05-02' }, parent: { name: 'Pat Example', email: 'pat@example.test', phone: '5550100000' } }, more);

test('a monthly plan: each unticked required box is marked, the first one is brought into view, nothing goes on', () => {
  const p = page(filled({ kind: 'monthly', agree: false, authorize: true, sameMonth: false }));
  assert.equal(p.validate(), false); assert.deepEqual(p.err(), ['agree', 'sameMonth']); assert.equal(p.scrolled(), 'agree'); assert.match(p.said[0], /Tick the three boxes/);
});
test('ticking the boxes takes the mark off and the enrollment goes on; the texting box is never required', () => {
  const e = filled({ kind: 'monthly', agree: false, authorize: false, sameMonth: false, smsOptIn: false }); const p = page(e);
  assert.equal(p.validate(), false); assert.deepEqual(p.err(), ['agree', 'authorize', 'sameMonth']);
  Object.assign(e, { agree: true, authorize: true, sameMonth: true }); assert.equal(p.validate(), true); assert.deepEqual(p.err(), []); assert.equal(p.said.length, 1);
});
test('a one-time purchase needs only the agreement box', () => {
  const p = page(filled({ kind: 'pack', agree: false })); assert.equal(p.validate(), false); assert.deepEqual(p.err(), ['agree']); assert.match(p.said[0], /Accept the enrollment agreement/);
});
test('the page has the mark, and a tick removes it at once', () => {
  assert.match(PAGE, /\.check\.err\{/); assert.match(PAGE, /if\(l&&i\.checked\)l\.classList\.remove\('err'\)/);
});

/* Dec 30, 2026 (App Testing, Changelog row 598): on a phone the message sat on the texting line under the three boxes. The page now
   moves so the whole group of boxes ends above the message, as long as the first unticked box stays in view. */
const SHIFT = PAGE.slice(PAGE.indexOf('function shiftFor('), PAGE.indexOf('function validate(){'));
const shiftFor = () => new Function(SHIFT + '\nreturn shiftFor;')();
test('the page moves just enough for the last box to end above the message', () => {
  const f = shiftFor();
  assert.equal(f(373, 696, 660), 48);            // the phone case the tester saw: the texting line ended 36 under the top of the message
  assert.equal(f(381, 549, 735), 0);             // desktop: the boxes are already clear, the page stays where it is
  assert.equal(f(100, 500, 300), 12);            // a short screen: never so far that the first unticked box goes under the header
  assert.equal(f(-240, 83, 660), -328);          // the first unticked box is above the screen: it is brought back under the header
  assert.equal(f(1200, 1523, 660), 875);         // the boxes are below the screen: they come up to sit above the message
});
test('validate says the message first, then moves the page by that much', () => {
  assert.match(SHIFT, /function boxShift\(/);
  const e = filled({ kind: 'monthly', agree: false, authorize: false, sameMonth: false }); const said = []; const order = []; let moved = null;
  const lab = { classList: { toggle() {} }, scrollIntoView() { order.push('center'); } };
  const app = { querySelector(q) { return /^input\[data-f=/.test(q) ? { closest: () => lab } : { classList: { toggle() {} } }; } };
  const validate = new Function('e', '$', 'toast', 'CAT', 'boxShift', 'window', SRC + '\nreturn validate;')(e, () => app, (t) => { said.push(t); order.push('say'); }, { camps: [] }, () => { order.push('measure'); return 48; }, { scrollBy(o) { moved = o.top; order.push('move'); } });
  assert.equal(validate(), false); assert.deepEqual(order, ['say', 'measure', 'move']); assert.equal(moved, 48); assert.equal(said.length, 1);
});
