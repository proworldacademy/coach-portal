'use strict';
/* R-040, the weekly note from the assigned coach (worked on / a win / next). Invented people. */
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeDb } = require('./fake-db');
const W = require('../lib/weeknote');

const seed = () => ({
  'players/a': { name: 'Ana A', status: 'active', coach: 'Kim', group: 'as' },
  'players/a/private/contact': { guardian: 'Pat A', phone: '5615550101', email: 'Pat@X.test' },
  'players/b': { name: 'Ben B', status: 'active', coach: 'Lee', coach2: 'Kim', group: 'as' },
  'players/c': { name: 'Cy C', status: 'active', coach: 'Lee', group: 'ft' },
  'players/n': { name: 'No Coach', status: 'active', coach: '', group: 'ft' },
  'players/z': { name: 'Zed Z', status: 'finished', coach: 'Kim' },
  'staff/kim@x.test': { name: 'Kim Coach', active: true, coachAs: 'Kim' }, 'staff/lee@x.test': { name: 'Lee Coach', active: true, coachAs: 'Lee' }
});
const kim = { email: 'kim@x.test', name: 'Kim Coach', keys: ['kim'] }; const owner = { email: 'o@x.test', name: 'Olga Owner', owner: true, keys: [] };
const WED = '2026-12-16';   // a Wednesday: the week of Monday Dec 14
const note = { player: 'a', worked: 'Serve toss and the split step.', win: 'Held a 20-ball rally.', next: 'Second serve under pressure.' };

test('the week is its Monday, Sunday included', () => { assert.equal(W.weekOf('2026-12-16'), '2026-12-14'); assert.equal(W.weekOf('2026-12-14'), '2026-12-14'); assert.equal(W.weekOf('2026-12-20'), '2026-12-14'); assert.equal(W.weekOf('2026-12-21'), '2026-12-21'); });

test('a coach sees the players they coach, as first, second or third coach (owner, Dec 20, 2026), with what is due this week', async () => {
  const db = fakeDb(seed()); const m = await W.mine(db, kim, WED);
  assert.deepEqual(m.players.map((p) => p.name), ['Ana A', 'Ben B'], 'Ben is Lee\'s player with Kim as second coach: Kim writes for him too');
  assert.deepEqual([m.week, m.done, m.due, m.notify], ['2026-12-14', 0, 2, false]);
  const txt = JSON.stringify(m); for (const k of ['5615550101', 'X.test', 'Pat A']) assert.ok(!txt.includes(k), 'no contact detail: ' + k);
});

test('saving: one note per player per week, replaced on a second save; nothing is sent while the switch is off', async () => {
  const db = fakeDb(seed()); const sent = []; const deps = { tellFamily: async (e, m) => sent.push([e, m]), now: 1000 };
  const r = await W.save(db, kim, note, WED, deps); assert.equal(r.week, '2026-12-14'); assert.equal(r.told, false); assert.equal(sent.length, 0);
  assert.equal(db._docs.get('weekNotes/2026-12-14_a').worked, note.worked); assert.equal(db._docs.get('weekNotes/2026-12-14_a').coach, 'Kim');
  await W.save(db, kim, Object.assign({}, note, { win: 'Won her first tiebreak.' }), '2026-12-18', { now: 2000 });
  const d = db._docs.get('weekNotes/2026-12-14_a'); assert.equal(d.win, 'Won her first tiebreak.'); assert.equal(d.at, 1000); assert.equal(d.editedAt, 2000);
  const m = await W.mine(db, kim, WED); assert.deepEqual([m.done, m.due], [1, 1], 'Ana is written; Ben (Kim is his second coach) is still due'); assert.equal(m.players[0].note.win, 'Won her first tiebreak.');
  assert.deepEqual(await W.forPlayer(db, 'a'), [], 'not shared yet: the family sees nothing');
  await W.save(db, kim, Object.assign({}, note, { share: true }), '2026-12-18', { now: 2500 });
  await W.save(db, kim, Object.assign({}, note, { share: true }), '2026-12-22', { now: 3000 }); assert.ok(db._docs.get('weekNotes/2026-12-21_a'), 'the next week is a new note');
  assert.deepEqual((await W.forPlayer(db, 'a')).map((x) => x.week), ['2026-12-21', '2026-12-14'], 'newest first, for the child\'s card');
});

test('who may write: the player\'s coaches, an owner; not another coach. And the note needs real content', async () => {
  const db = fakeDb(seed());
  await assert.rejects(() => W.save(db, kim, Object.assign({}, note, { player: 'c' }), WED), /written by the player's coach/);
  assert.equal((await W.save(db, kim, Object.assign({}, note, { player: 'b' }), WED)).ok, true, 'a second coach may write it');
  assert.equal((await W.save(db, owner, Object.assign({}, note, { player: 'c' }), WED)).ok, true);
  await assert.rejects(() => W.save(db, kim, { player: 'a', worked: '', win: 'x', next: 'y' }, WED), /worked on/);
  await assert.rejects(() => W.save(db, kim, { player: 'a', worked: 'Footwork.' }, WED), /a win or what is next/);
  await assert.rejects(() => W.save(db, kim, Object.assign({}, note, { player: 'nobody' }), WED), /not on the roster/);
  const long = await W.save(db, kim, Object.assign({}, note, { worked: 'x'.repeat(900) }), WED); assert.equal(long.note.worked.length, W.MAX);
});

test('telling the family: only an owner switches it on; then one notice, at the first save, with the three lines', async () => {
  const db = fakeDb(seed()); const sent = []; const deps = { tellFamily: async (e, m) => sent.push([e, m]) };
  await assert.rejects(() => W.setNotify(db, kim, { on: true }), /Only an owner/);
  assert.deepEqual(await W.setNotify(db, owner, { on: true }), { on: true });
  const r0 = await W.save(db, kim, note, WED, deps); assert.equal(r0.told, false, 'saved for the coaches only: nobody is told'); assert.equal(sent.length, 0);
  const r = await W.save(db, kim, Object.assign({}, note, { share: true }), WED, deps); assert.equal(r.told, true); assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'pat@x.test'); assert.match(sent[0][1].title, /Ana's week, from Coach Kim/); assert.match(sent[0][1].text, /Worked on: Serve toss/); assert.match(sent[0][1].text, /A win: Held/); assert.match(sent[0][1].text, /Next: Second serve/);
  await W.save(db, kim, Object.assign({}, note, { next: 'Returns.' }), WED, deps); assert.equal(sent.length, 1, 'an edit does not write to the family again');
  const r2 = await W.save(db, kim, Object.assign({}, note, { player: 'b' }), WED, deps); assert.equal(r2.told, false, 'no e-mail on file: saved, nobody told'); assert.equal(sent.length, 1);
});

test('Admin: per coach, how many notes are in and who is still due', async () => {
  const db = fakeDb(seed()); await W.save(db, kim, note, WED);
  const o = await W.overview(db, WED); assert.deepEqual([o.week, o.players, o.done, o.noCoach], ['2026-12-14', 3, 1, 1]);
  const lee = o.coaches.find((c) => c.coach === 'Lee'); assert.deepEqual([lee.players, lee.done, lee.due], [2, 0, ['Ben B', 'Cy C']]); assert.equal(o.coaches[0].coach, 'Lee', 'the coach with the most due comes first');
  const txt = JSON.stringify(o); for (const k of ['5615550101', 'x.test', 'X.test']) assert.ok(!txt.includes(k), k);
});

test('the pages: the note is written on the coach\'s My players row; Admin sees who is due; the engine routes are there', () => {
  const fs = require('fs'); const path = require('path'); const root = path.join(__dirname, '..', '..');
  const portal = fs.readFileSync(path.join(root, 'portal', 'index.html'), 'utf8'); const admin = fs.readFileSync(path.join(root, 'backend', 'index.html'), 'utf8'); const src = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
  assert.match(portal, /api\('weeknotes\/save', \{ player: pid, worked: d\.worked, win: d\.win, next: d\.next, clip: d\.clip \|\| '', share \}\)/); assert.match(portal, /data-wn-f="\$\{k\}" data-dictate="in"/); assert.match(portal, /\$\{wknRow\(p\)\}/);
  assert.match(admin, /data-wn-open>Weekly notes<\/button>/); assert.match(admin, /\/api\/admin\/weeknotes/);
  for (const r of ["'POST /coach/weeknotes'", "'POST /coach/weeknotes/save'", "'POST /coach/weeknotes/notify'", "'GET /admin/weeknotes'"]) assert.ok(src.includes('route === ' + r), r);
});

test('R-043, the duty board: the coach\'s Needs you card counts the weekly notes still due, and a director sees them per coach', () => {
  const fs = require('fs'); const path = require('path'); const root = path.join(__dirname, '..', '..');
  const portal = fs.readFileSync(path.join(root, 'portal', 'index.html'), 'utf8'); const src = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
  assert.match(portal, /'Players need their weekly note'/); assert.match(portal, /<span class="fx-k">Weekly notes<\/span>/); assert.match(portal, /weekly \$\{c\.notes === 1 \? 'note' : 'notes'\} to write/);
  assert.match(src, /route === 'POST \/coach\/weeknotes\/overview'\) \{ if \(!\(who\.owner \|\| who\.admin \|\| who\.director\)\) throw/);
});

test('R-045, the voice note: what the coach said is sorted into the three lines; only a draft, nothing saved; an empty line stays empty', async () => {
  const A = require('../lib/assistant'); const db = fakeDb(Object.assign(seed(), { 'settings/ai': { anthropicKey: 'sk-ant-test' } })); let got = null;
  A._useModel(async (m) => { got = m; return 'Here it is: {"worked":"The serve toss and moving the feet before every ball.","win":"She held a 20-ball rally — her longest yet.","next":""}'; });
  const r = await A.noteDraft(db, 'so this week Ana we did a lot of serve toss and split step, um, she held a twenty ball rally which is her longest', 'Ana');
  assert.deepEqual(r, { ok: true, worked: 'The serve toss and moving the feet before every ball.', win: 'She held a 20-ball rally, her longest yet.', next: '' });
  assert.match(got.system, /Use only what the coach said/); assert.match(got.system, /do not invent it/); assert.match(got.user, /The player: Ana/); assert.match(got.user, /twenty ball rally/);
  assert.equal(db._docs.get('weekNotes/2026-12-14_a'), undefined, 'a draft saves nothing');
  await assert.rejects(() => A.noteDraft(db, 'ok', 'Ana'), /a few sentences/);
  A._useModel(async () => 'not json at all'); await assert.rejects(() => A.noteDraft(db, 'we worked on the serve toss this week', 'Ana'), /unreadable/);
  A._useModel(async () => '{"worked":"","win":"","next":""}'); await assert.rejects(() => A.noteDraft(db, 'we worked on the serve toss this week', 'Ana'), /empty/);
  A._useModel(null);
  const fs = require('fs'); const path = require('path'); const root = path.join(__dirname, '..', '..');
  assert.match(fs.readFileSync(path.join(root, 'portal', 'index.html'), 'utf8'), /api\('weeknotes\/draft', \{ said: d\.said, kid:/); assert.match(fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8'), /route === 'POST \/coach\/weeknotes\/draft'/);
});

test('the note names the coach who wrote it: a second coach\'s note is in their name, an owner\'s in the first coach\'s, and an edit keeps it', async () => {
  const db = fakeDb(seed()); const sent = []; const deps = { tellFamily: async (e, m) => sent.push([e, m]), now: 1000 };
  db._docs.set('settings/weekNotes', { notify: true }); db._docs.set('players/b/private/contact', { email: 'fam@x.test' });
  const lee = { email: 'lee@x.test', name: 'Lee Coach', keys: ['lee'] };
  const r = await W.save(db, kim, Object.assign({}, note, { player: 'b', share: true }), WED, deps);
  assert.equal(r.note.coach, 'Kim', 'Kim is Ben\'s second coach and wrote it: the family reads Kim, not Lee');
  assert.equal(sent.length, 1); assert.match(sent[0][1].title, /from Coach Kim$/); assert.match(sent[0][1].text, /from Coach Kim\./);
  assert.equal((await W.forPlayer(db, 'b'))[0].coach, 'Kim', 'the child\'s card says Kim too');
  await W.save(db, lee, Object.assign({}, note, { player: 'b', win: 'Edited by the first coach.' }), WED, { now: 2000 });
  assert.equal(db._docs.get('weekNotes/2026-12-14_b').coach, 'Kim', 'an edit by the first coach keeps the writer\'s name');
  const o = await W.save(db, owner, Object.assign({}, note, { player: 'c' }), WED, { now: 3000 }); assert.equal(o.note.coach, 'Lee', 'an owner writes in the first coach\'s name');
  const k = await W.save(db, kim, note, WED, { now: 4000 }); assert.equal(k.note.coach, 'Kim', 'the first coach, as before');
});
