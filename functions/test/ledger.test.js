'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const LEDGER = require('../lib/ledger');
const CAL = require('../lib/calendar');

/* February 2027: a plain month in term. An invented player on Mondays and Wednesdays. */
const M = '2027-02';
const mons = []; const weds = [];
for (let d = 1; d <= 28; d++) { const s = `${M}-${String(d).padStart(2, '0')}`; if (!CAL.isTrainingDay(s)) continue; if (CAL.dow(s) === 1) mons.push(s); if (CAL.dow(s) === 3) weds.push(s); }
const player = { id: 'p1', name: 'Mia Marlowe', group: 'as', enroll: { program: 'afterschool', plan: '2d', days: ['Mon', 'Wed'] } };
const sheet = (date, pid, present, noshow) => ({ date, posted: true, sid: 'as', courts: { 1: present ? [{ pid, present: true }] : [] }, recon: { noshow: noshow ? [pid] : [] } });

test('ledger: a month not yet played issues every package day and all of it is left', () => {
  const l = LEDGER.monthLedger(player, M, {}, '2027-01-20');
  assert.equal(l.totals.issued, mons.length + weds.length);
  assert.equal(l.totals.left, l.totals.issued);
  assert.equal(l.totals.attended, 0);
  assert.ok(l.lines.every((x) => x.type === 'session' && x.state === 'upcoming'));
});

test('ledger: attended, canceled in time, canceled late, no-show and a make-up each land in their own column', () => {
  const src = {
    days: [{ player: 'p1', date: weds[0], kind: 'away' }, { player: 'p1', date: mons[1], kind: 'away', late: true }, { player: 'p1', date: `${M}-26`, kind: 'makeup' }],
    sheets: [sheet(mons[0], 'p1', true), sheet(weds[1], 'p1', false, true)]
  };
  const today = weds[2];
  const l = LEDGER.monthLedger(player, M, src, today);
  const at = (d, t) => l.lines.find((x) => x.date === d && x.type === (t || 'session'));
  assert.equal(at(mons[0]).state, 'attended');
  assert.equal(at(weds[0]).state, 'credit'); assert.equal(at(weds[0]).credit, true);
  assert.equal(at(mons[1]).state, 'late'); assert.equal(at(mons[1]).credit, false);
  assert.equal(at(weds[1]).state, 'noshow'); assert.equal(at(weds[1]).credit, false);
  assert.equal(at(`${M}-26`, 'makeup').state, 'upcoming');
  assert.deepEqual([l.totals.attended, l.totals.credit, l.totals.late, l.totals.noshow, l.totals.makeup], [1, 1, 1, 1, 1]);
  assert.equal(l.totals.creditsLeft, 0, 'the one credit is used by the make-up');
  const ahead = l.lines.filter((x) => x.state === 'upcoming').length;
  assert.equal(l.totals.left, ahead);
});

test('ledger: a credit not placed yet counts in what is left; a rain call gives a credit; the court wins over a cancel', () => {
  const src = { days: [{ player: 'p1', date: mons[0], kind: 'away' }, { player: 'p1', date: weds[0], kind: 'away' }], sheets: [sheet(weds[0], 'p1', true)], rain: [{ date: mons[1] }] };
  const l = LEDGER.monthLedger(player, M, src, `${M}-28`);
  assert.equal(l.lines.find((x) => x.date === weds[0]).state, 'attended');
  assert.equal(l.lines.find((x) => x.date === mons[1]).state, 'rain');
  assert.equal(l.totals.creditsLeft, 2);
  assert.ok(l.totals.unmarked > 0, 'days that passed with no list are shown as unmarked, not as attended');
});

test('ledger: a by-the-session player is issued only what the family booked', () => {
  const flex = { id: 'p2', name: 'Leo Marlowe', group: 'ft', enroll: { kind: 'pack', days: [] } };
  const l = LEDGER.monthLedger(flex, M, { days: [{ player: 'p2', date: mons[0], kind: 'book', sessions: ['ft1'] }, { player: 'p2', date: '2027-03-01', kind: 'book' }] }, '2027-01-20');
  assert.equal(l.totals.issued, 1); assert.equal(l.lines[0].type, 'booked');
});

test('ledger: another month\'s credit does not carry in', () => {
  const l = LEDGER.monthLedger(player, M, { days: [{ player: 'p1', date: '2027-01-13', kind: 'away' }] }, '2027-01-20');
  assert.equal(l.totals.creditsLeft, 0);
});

test('a credit Admin adds by hand counts in the month; an extra session from a package is listed and uses no credit', () => {
  const p = { id: 'p9', name: 'Leo Example', enroll: { days: ['Mon', 'Wed', 'Fri'], start: '2027-01-04' } };
  const base = LEDGER.monthLedger(p, '2027-01', {}, '2027-01-10');
  const withCredit = LEDGER.monthLedger(p, '2027-01', { credits: [{ player: 'p9', date: '2027-01-12', source: 'admin' }, { player: 'p9', date: '2027-01-13', source: 'rain' }, { player: 'p9', date: '2027-02-02', source: 'admin' }] }, '2027-01-10');
  assert.equal(withCredit.totals.creditsLeft, base.totals.creditsLeft + 2, 'the Admin credit and the rain-call credit both count (App Testing, Dec 17)'); assert.equal(withCredit.totals.granted, 2);
  const sameRainDay = LEDGER.monthLedger(p, '2027-01', { rain: [{ date: '2027-01-13' }], credits: [{ player: 'p9', date: '2027-01-13', source: 'rain' }] }, '2027-01-10');
  assert.equal(sameRainDay.totals.granted, 0, 'a rain day already in the rain list is never counted twice');
  const withExtra = LEDGER.monthLedger(p, '2027-01', { credits: [{ player: 'p9', date: '2027-01-12', source: 'admin' }], days: [{ date: '2027-01-14', kind: 'makeup', pack: true }] }, '2027-01-10');
  assert.equal(withExtra.totals.creditsLeft, base.totals.creditsLeft + 1, 'the extra session does not use the credit');
  assert.equal(withExtra.totals.extra, 1); assert.ok(withExtra.lines.some((l) => l.date === '2027-01-14' && l.type === 'extra'));
});

test('R-017 the coach\'s marks from the phone roster count: Present and Late are attended, Absent is a no-show, Absent after "Not coming" changes nothing, and a list posted on the Admin page wins', () => {
  const src = {
    days: [{ player: 'p1', date: weds[1], kind: 'away' }],
    sheets: [sheet(weds[0], 'p1', false, true)],
    coach: [{ player: 'p1', date: mons[0], mark: 'present' }, { player: 'p1', date: mons[1], mark: 'late' }, { player: 'p1', date: mons[2], mark: 'absent' },
      { player: 'p1', date: weds[1], mark: 'absent', away: true }, { player: 'p1', date: weds[0], mark: 'present' }, { player: 'other', date: weds[2], mark: 'present' }]
  };
  const l = LEDGER.monthLedger(player, M, src, `${M}-28`); const at = (d) => l.lines.find((x) => x.date === d && x.type === 'session');
  assert.equal(at(mons[0]).state, 'attended'); assert.equal(at(mons[1]).state, 'attended'); assert.equal(at(mons[2]).state, 'noshow');
  assert.equal(at(weds[1]).state, 'credit', 'the family said Not coming in time: the credit stands');
  assert.equal(at(weds[0]).state, 'noshow', 'the posted list wins over the coach mark');
  assert.notEqual(at(weds[2]).state, 'attended', 'another player\'s mark is not counted');
});
