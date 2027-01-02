'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const { fakeDb } = require('./fake-db'); const O = require('../lib/weekolivia'); const IDEAS = require('../lib/ideas');
const own = { email: 'o@x', name: 'Olive' }; const db = () => { IDEAS.forget(); return fakeDb({ 'settings/ai': { anthropicKey: 'sk-ant-x' } }); };
const say = (text, status) => async () => ({ ok: !status, status: status || 200, json: async () => (status ? { error: { message: 'no' } } : { content: [{ type: 'text', text }] }) });

test('Olivia on the week board: only moves and values the board knows come back', () => {
  const c = (l) => O.clean(l, 3, ['Under 14'], ['Nico']);
  assert.deepEqual(c([{ op: 'place', who: [0, 2, 7, { new: ' Sofia  Nova ' }], court: 5 }]), [{ op: 'place', who: [0, 2, { new: 'Sofia Nova' }], court: '5' }]);
  assert.deepEqual(c([{ op: 'place', who: [0], court: '99' }, { op: 'place', who: [9], court: '1' }, { op: 'place', who: [0], court: '1', day: 9 }, { op: 'place', who: [0], court: '1', session: '3:00' }, { op: 'drop' }, null, 'x', { op: 'group', courts: ['1'], group: 'Nobody' }, { op: 'week', who: [0], days: [], sessions: ['9:30'] }, { op: 'away', who: [0], until: 'soon' }]), []);
  assert.deepEqual(c([{ op: 'group', courts: ['s', '1', '77'], group: 'Under 14', coaches: ['Nico', 'Zed'] }]), [{ op: 'group', courts: ['S', '1'], group: 'Under 14', coaches: ['Nico'] }]);
});
test('Olivia on the week board: signed-in coaches only, words around the answer do not matter, a bad answer is an error', async () => {
  O._reset(); await assert.rejects(O.ask(db(), {}, { text: 'x' }), { status: 403 }); await assert.rejects(O.ask(db(), own, { text: ' ' }), { status: 400 });
  const b = { text: 'can you put Jorja on 5', people: ['Georgia Blake, 10 & Under'], groups: [], coaches: [], board: 'x' };
  const a1 = await O.ask(db(), own, b, { fetch: say('Sure: {"reply":"Georgia is on court 5 {ok}.","ops":[{"op":"place","who":[0],"court":"5"}]} bye') }); delete a1.ms; assert.deepEqual(a1, { reply: 'Georgia is on court 5 {ok}.', ops: [{ op: 'place', who: [0], court: '5' }] });
  await assert.rejects(O.ask(db(), own, b, { fetch: say('no json') }), { status: 502 }); await assert.rejects(O.ask(db(), own, b, { fetch: say('', 529) }), { status: 502 });
  IDEAS.forget(); await assert.rejects(O.ask(fakeDb({}), own, b), { status: 409 }); IDEAS.forget();
});
test('Olivia on the week board: twenty questions a minute for one coach', async () => {
  O._reset(); const d = db(); for (let i = 0; i < 20; i++) await O.ask(d, own, { text: 'x' }, { fetch: say('{"reply":"y","ops":[]}') }); await assert.rejects(O.ask(d, own, { text: 'x' }, { fetch: say('{}') }), { status: 429 }); O._reset(); IDEAS.forget();
});
test('Olivia on the week board: groups, coaches, attendance, pages and other weeks', () => {
  const c = (l) => O.clean(l, 3, ['Under 14'], ['Nico', 'Eric']);
  assert.deepEqual(c([{ op: 'newgroup', group: 'Camp', coaches: ['Nico', 'Zed'] }, { op: 'join', who: [1], group: 'Camp' }, { op: 'newgroup', group: 'under 14' }, { op: 'editgroup', group: 'Nobody' }]), [{ op: 'newgroup', group: 'Camp', coaches: ['Nico'], signups: false }, { op: 'join', who: [1], group: 'Camp' }]);
  assert.deepEqual(c([{ op: 'show', page: 'players', week: '2027-02-01', group: 'Under 14' }, { op: 'show', page: 'billing' }]), [{ op: 'show', page: 'players', week: '2027-02-01', group: 'Under 14' }, { op: 'show', page: 'courts' }]);
  assert.deepEqual(c([{ op: 'week', who: [0], how: 'last' }, { op: 'coach', who: [0], second: 'Eric' }, { op: 'coach', who: [0], coach: 'Zed' }, { op: 'rename', who: [0, 1], name: 'X' }, { op: 'came', who: [2], came: false, day: 1 }, { op: 'leave', who: [] }]), [{ op: 'week', who: [0], days: [], sessions: [], how: 'last' }, { op: 'coach', who: [0], second: 'Eric' }, { op: 'came', day: 1, who: [2], came: false }]);
});
test('Olivia on the week board: she thinks little, and only an owner can name another way', async () => {
  O._reset(); const sent = []; const f = async (u, o) => { sent.push(JSON.parse(o.body)); return say('{"reply":"y","ops":[]}')(); }; await O.ask(db(), own, { text: 'x', way: 'a' }, { fetch: f }); await O.ask(db(), { email: 'p@x', owner: true }, { text: 'x', way: 'a' }, { fetch: f });
  assert.notEqual(sent[0].output_config.effort, 'high'); assert.equal(sent[1].output_config.effort, 'high'); O._reset();
});
test('Olivia on the week board: an empty answer, or one without a known move, is asked once more', async () => {
  O._reset(); let n = 0; const f = (first) => async (u, o) => (n++ ? say('{"reply":"Done.","ops":[{"op":"place","who":[0],"court":"5"}]}') : say(first))(u, o); const b = { text: 'x', people: ['Ana A'] };
  for (const bad of ['{"reply":"","ops":[]}', '{"reply":"Done.","ops":[{"op":"fly"}]}', 'hm']) { n = 0; const r = await O.ask(db(), own, b, { fetch: f(bad) }); assert.equal(n, 2); assert.equal(r.ops.length, 1); }
  n = 0; const q = await O.ask(db(), own, b, { fetch: async (u, o) => { n++; return say('{"reply":"Nobody.","ops":[]}')(u, o); } }); assert.equal(n, 1); assert.equal(q.reply, 'Nobody.'); O._reset();
});
