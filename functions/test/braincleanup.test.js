'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const A = require('../lib/assistant'); const B = require('../lib/brain');
const { fakeDb } = require('./fake-db');

/* "What the AI knows" (Dec 18, 2026): Clean up, one length for an answer, the microphone inside the box. Invented words only. */
const seed = () => ({ 'settings/ai': { anthropicKey: 'sk-ant-test' }, 'settings/brain': { notes: '', learned: [], open: [{ id: 'o1', q: 'Is the pro shop open on Sundays?', at: 1, n: 1, src: 'app' }] } });
const owner = { email: 'owner@example.test', owner: true };

test('clean up: the owner\'s words go to the model with the rules, and the tidy answer comes back, nothing saved', async () => {
  const db = fakeDb(seed()); B._reset(); let got = null;
  A._useModel(async (m) => { got = m; return '"The pro shop is open on Sundays from 9 AM to 1 PM."'; });
  const r = await A.cleanAnswer(db, 'Is the pro shop open on Sundays?', 'yeah so um the shop, it is open sundays, like nine to one I think, yeah nine to one');
  assert.equal(r.clean, 'The pro shop is open on Sundays from 9 AM to 1 PM.'); assert.equal(r.needsYou, false);
  assert.match(got.system, /Keep every fact/); assert.match(got.system, /Add no fact/); assert.match(got.system, /no em dashes/); assert.match(got.user, /nine to one/); assert.match(got.user, /pro shop open on Sundays/);
  const b = await B.get(db, true); assert.equal(b.learned.length, 0, 'nothing is taught by Clean up'); assert.equal(b.open.length, 1);
  A._useModel(null);
});

test('clean up: brackets ask the owner, a long reply is cut at a whole sentence, dashes go, nothing typed is refused', async () => {
  const db = fakeDb(seed());
  A._useModel(async () => 'We are open that day [OWNER: WHICH HOURS?].'); assert.equal((await A.cleanAnswer(db, 'q is here', 'open that day')).needsYou, true);
  A._useModel(async () => 'First sentence here. ' + 'Word '.repeat(200) + 'end.'); const long = await A.cleanAnswer(db, 'q is here', 'some words'); assert.ok(long.clean.length <= B.MAX_ANSWER); assert.ok(!/\s$/.test(long.clean));
  A._useModel(async () => 'Camp runs daily — bring water.'); assert.equal((await A.cleanAnswer(db, 'q is here', 'camp daily bring water')).clean, 'Camp runs daily, bring water.');
  await assert.rejects(() => A.cleanAnswer(db, 'q is here', '  '), /Type or dictate/);
  A._useModel(async () => ''); await assert.rejects(() => A.cleanAnswer(db, 'q is here', 'words'), /empty/);
  A._useModel(null);
});

test('fit: under the limit is left alone; over it ends on a whole sentence or a whole word', () => {
  assert.equal(A.fit('Short one.', 500), 'Short one.');
  const s = 'A first sentence that is fairly long. A second sentence that is also long. A third one that will not fit at all in here.';
  assert.equal(A.fit(s, 80), 'A first sentence that is fairly long. A second sentence that is also long.');
  assert.equal(A.fit('abcdefgh ijklmnop qrstuvwx', 20), 'abcdefgh ijklmnop');
});

test('one length: the engine refuses a longer answer, tells the page the limit, and the assistants read all of a full one', async () => {
  const db = fakeDb(seed()); B._reset(); assert.equal(B.MAX_ANSWER, 500);
  await assert.rejects(() => B.admin(db, owner, { action: 'teach', id: 'o1', q: 'Is the pro shop open on Sundays?', a: 'x'.repeat(501) }), /too long/);
  const full = ('Open nine to one. '.repeat(40)).slice(0, 499) + 'Z';
  const v = await B.admin(db, owner, { action: 'teach', id: 'o1', q: 'Is the pro shop open on Sundays?', a: full });
  assert.equal(v.maxAnswer, 500); assert.equal(v.learned[0].a.length, 500); assert.equal(v.open.length, 0);
  assert.ok(B.text(await B.get(db, true), '2026-12-18').includes(full), 'not one character is dropped on the way to the assistants');
});

test('the page: Clean up beside Generate answer, the box stops at the limit with a counter, the microphone sits inside the box', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8'); const mic = fs.readFileSync(path.join(__dirname, '..', '..', 'shared', 'dictate.js'), 'utf8');
  assert.match(html, /data-clean=/); assert.match(html, /action: "clean"/); assert.match(html, /data-dictate="in"/); assert.match(html, /maxlength="' \+ MAXA \+ '"/); assert.match(html, /data-left=/); assert.match(html, /" left"/);
  assert.ok(html.indexOf('>Clean up</button>') < html.indexOf('>Generate answer</button>'));
  assert.ok(!/maxlength="600"/.test(html));
  assert.match(mic, /data-dictate'\) === 'in'/); assert.match(mic, /#pw-mic\.in\{/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8'); assert.match(src, /b\.action === 'clean'[^\n]*cleanAnswer/); assert.ok(src.indexOf("b.action === 'clean'") > src.indexOf("if (!who.owner) throw S.err(403, 'owner', 'Owners only.'); if (route === 'POST /admin/brain'") - 1, 'owners only, like the rest of the card');
});
