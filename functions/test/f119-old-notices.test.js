const test = require('node:test');
const assert = require('node:assert/strict');

/* F-119, second pass (Dec 20, 2026): App Testing still saw two notices that stop mid-sentence, one on half a date. */
test('F-119: a notice is cut on a whole word with the date in words, and an old cut notice reads clean', () => {
  const N = require('../lib/notices');
  const said = 'Leo M. trains Mon, Wed from 2027-01-01 (now Mon, Wed, Fri). The monthly price changes from $3 to $1 on the next charge. Nothing is charged today. To take it back, open Change my plan and pick the old days before 2027-01-01.';
  const body = N.pushBody(said);
  assert.ok(body.length <= 180); assert.match(body, /…$/); assert.doesNotMatch(body, /20\d\d-\d/); assert.match(body, /from Jan 1, 2027/);
  assert.equal(N.pushBody('Short line.\nSecond line.'), 'Short line. Second line.');
  /* what the database still holds from before: cut at 180 letters wherever that fell */
  const old = said.slice(0, 180);
  const read = N.tidyCut(old, 180);
  assert.match(read, /…$/); assert.doesNotMatch(read, /20\d\d-/); assert.doesNotMatch(read, /\s…$/);
  const halfDate = N.tidyCut('x'.repeat(150) + ' pick the old days before 2027-01', 180);
  assert.match(halfDate, /pick the old days before…$/);
  /* a whole notice is left as it is */
  assert.equal(N.tidyCut('Your request is done.', 180), 'Your request is done.');
  assert.equal(N.tidyCut('Leo: new training days from 01/01', 120), 'Leo: new training days from 01/01');
  assert.equal(N.tidyCut('Paid before 2027-01-01.', 180), 'Paid before Jan 1, 2027.');
});

test('F-119: the list behind the bell tidies an old personal notice and leaves a broadcast alone', async () => {
  const N = require('../lib/notices');
  const cut = ('Mia M. trains Tue, Thu from 2027-01-01 (now Mon, Wed). ' + 'The price stays the same. '.repeat(4) + 'To take it back, open Change my plan now').slice(0, 180);
  const rows = { a: { title: 'Mia: new training days from 01/01', body: cut, state: 'sent', sentAt: 1000, to: ['p@example.com'], personal: true, kind: 'news' },
    b: { title: 'Courts closed', body: 'Rain today', state: 'sent', sentAt: 900, to: ['p@example.com'], kind: 'news' } };
  const db = { collection: () => ({ get: async () => ({ docs: Object.keys(rows).map((id) => ({ id, data: () => rows[id] })) }) }), doc: () => ({ get: async () => ({ exists: false }) }) };
  N._clock(() => 2000);
  const out = await N.forFamily(db, 'p@example.com'); N._clock();
  const a = out.items.find((x) => x.id === 'a'); const b = out.items.find((x) => x.id === 'b');
  assert.match(a.body, /…$/); assert.match(a.body, /Jan 1, 2027/); assert.equal(a.title, 'Mia: new training days from 01/01');
  assert.equal(b.body, 'Rain today');
});
