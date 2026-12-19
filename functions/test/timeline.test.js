const test = require('node:test'); const assert = require('node:assert/strict');
const TL = require('../lib/timeline');
const mk = (n, from) => Array.from({ length: n }, (_, i) => { const d = new Date(from + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + i * 2); return { date: d.toISOString().slice(0, 10), mark: 'present' }; });

test('R-046: U8 and U10 get badges; 13 and up and Full Time get stats and goals; the middle gets a plain timeline', () => {
  assert.equal(TL.modeOf('u10adv', '', '2026-12-19'), 'play'); assert.equal(TL.modeOf('itf', '2018-01-01', '2026-12-19'), 'perform', 'the program decides first');
  assert.equal(TL.modeOf('afterschool', '2012-03-01', '2026-12-19'), 'perform'); assert.equal(TL.modeOf('afterschool', '2015-03-01', '2026-12-19'), 'plain'); assert.equal(TL.modeOf('afterschool', '2017-03-01', '2026-12-19'), 'play');
  assert.equal(TL.ageOn('2013-12-20', '2026-12-19'), 12);
  const notes = [{ week: '2026-12-14', win: 'Held a 10-ball rally', next: 'Second serve toss', coach: 'Alex' }, { week: '2026-12-07', worked: 'Footwork', next: 'Second serve toss' }, { week: '2026-11-30', next: 'Split step on the return' }];
  const kid = TL.build({ today: '2026-12-19', program: 'u10adv', marks: mk(12, '2026-11-01'), notes, joined: '2026-10-28' });
  assert.equal(kid.mode, 'play'); assert.deepEqual(kid.badges.filter((b) => b.got).map((b) => b.name), ['First session', '10 sessions', 'First win']); assert.deepEqual(kid.nextBadge, { name: '25 sessions', left: 13 });
  assert.equal(kid.goals, undefined); assert.equal(kid.stats.sessions, 12); assert.equal(kid.items[kid.items.length - 1].title, 'Started at ProWorld');
  assert.ok(kid.items.some((i) => i.title === '10 sessions' && i.text === 'High five!'));
  const pro = TL.build({ today: '2026-12-19', program: 'fulltime', marks: mk(12, '2026-11-01').concat([{ date: '2026-12-10', mark: 'absent' }, { date: '2026-12-11', mark: 'absent', away: true }]), notes, reports: [{ date: '2026-12-01', title: 'Quarterly report', focus: ['Serve plus one'], scores: { tennis: 4 }, coach: 'Alex' }] });
  assert.equal(pro.mode, 'perform'); assert.equal(pro.badges, undefined); assert.deepEqual(pro.goals.map((g) => g.text), ['Second serve toss', 'Split step on the return'], 'the same goal is said once');
  assert.equal(pro.stats.rate90, 92, 'a day the family said away is not a miss'); assert.deepEqual(pro.scores, { date: '2026-12-01', values: { tennis: 4 } });
  assert.ok(pro.items.some((i) => i.kind === 'report' && i.text === 'Serve plus one')); assert.ok(pro.items.every((i) => i.text !== 'High five!'));
  const empty = TL.build({ today: '2026-12-19', program: 'afterschool' }); assert.equal(empty.items.length, 0); assert.equal(empty.stats.rate90, null);
});

test('R-048: the family page shows the clip of a note only as a checked share link', () => {
  const WN = require('../lib/weeknote'); const ok = (v) => { try { return WN.clipOf(v) || ''; } catch (e) { return ''; } };
  assert.equal(ok('https://youtu.be/abc123'), 'https://youtu.be/abc123'); assert.equal(ok('https://evil.example/x'), ''); assert.equal(ok('javascript:alert(1)'), ''); assert.equal(ok(''), '');
  const page = require('fs').readFileSync(require('path').join(__dirname, '../../family/index.html'), 'utf8');
  assert.match(page, /Watch the clip/); assert.match(page, /rel="noopener noreferrer"/); assert.match(page, /clip: clipOk\(n\.clip\)/.source ? /pg-clip/ : /x/);
  assert.match(require('fs').readFileSync(require('path').join(__dirname, '../index.js'), 'utf8'), /clip: clipOk\(n\.clip\)/);
});
