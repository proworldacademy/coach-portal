'use strict';
/* Pay profiles (Lorenzo's payroll plan, approved Dec 21, 2026; step 1 of 3). One clean record per worker, coach or not:
   what they may work, how they are paid, their rates, their private-lesson rules, and how the payout is booked.
     payProfiles/<key>     the profile below. Owners only: the engine answers nobody else, and the database rules give
                           this collection to nobody (it is read and written here, with the engine's own access).
     settings/payPositions { list: [{ id, label, qbClass }] }   the positions and the QuickBooks class of each (owners).
   Nothing is paid from here and nothing is sent to Gusto or QuickBooks. The payroll page of today keeps its own numbers
   (settings/payroll) until the new engine (step 2) reads these profiles; a worker with old rates and no profile yet is
   shown a starting profile made from those rates, saved only when an owner presses Save.

   A profile:
     { key, name, email, active,
       positions: ['fullday', 'afterschool', ...],                      what this person may be scheduled or log time as
       payType: 'hourly' | 'salary' | 'revshare' | 'excluded',          excluded = never in payout totals (an owner)
       cadence: 'semi' | 'monthly',                                     1 to 15 and 16 to the end, or the month
       hourly:  [{ position, rate }],                                   an hourly rate per position
       salary:  [{ position, amount }],                                 per half month, split by QuickBooks class
       privates: { rules: [{ label, minutes, kind, tier, minHours, mode, pct, perHour }],   first rule that fits wins
                   comped: { m45, m60, perHour } },                     what the coach gets for a 0 dollar family lesson
       payout: { method, payee, qbAccount, passThrough, passRate },     how it is booked; passThrough = the key of the
                                                                        worker whose W-2 run carries this person
       note, by, at } */
const S = require('./stripe');
const CC = require('./coachcal');
const SCH = require('./schedule');
const { fold } = CC;

let CLOCK = () => Date.now();
const r2 = (n) => Math.round(n * 100) / 100;
const POSITIONS = [
  { id: 'fullday', label: 'Junior Full Day', qbClass: 'Full Day' }, { id: 'afterschool', label: 'Junior Afterschool', qbClass: 'Afterschool' },
  { id: 'u10', label: '10 & Under', qbClass: '10 & Under' }, { id: 'tour', label: 'Tour Team', qbClass: 'Tour Team' }, { id: 'camps', label: 'Camps', qbClass: 'Camps' },
  { id: 'fitness', label: 'Fitness', qbClass: 'Fitness' }, { id: 'maintenance', label: 'Maintenance', qbClass: 'Maintenance' }, { id: 'admin', label: 'Admin', qbClass: 'Admin' }];
const PAY_TYPES = { hourly: 'Hourly', salary: 'Half-month salary', revshare: 'Revenue share / court rental', excluded: 'Not in payroll' };
const CADENCES = { semi: 'Twice a month (1 to 15, 16 to the end)', monthly: 'Monthly (month end)' };
const METHODS = { gusto_w2: 'Gusto W-2', gusto_1099: 'Gusto 1099', ach: 'ACH', zelle: 'Zelle' };
const ACCOUNTS = { 5000: '5000 W-2 Tennis', 5010: '5010 1099 Tennis', 5020: '5020 Soccer', 5100: '5100 Fitness', 6001: '6001 Admin / Maintenance' };
const MODES = { pct: 'A share of the price booked', flat: 'A flat amount per hour', reverse: 'Coach keeps it all, owes a share back' };
const KINDS = { '': 'Any lesson', private: 'Private', semi: 'Semi-private', package: 'From a package' };
const TIERS = { '': 'Any client', legacy: 'Legacy-rate client', new: 'New-rate client' };
const LENGTHS = [0, 30, 45, 60, 90];

const owner = (who) => { if (!who || !who.owner) throw S.err(403, 'owner', 'Pay profiles are for the owners.'); };
const bad = (what) => S.err(400, 'profile', what);
const money = (v, max, what) => { if (v === '' || v == null) return 0; const x = Number(v); if (!Number.isFinite(x) || x < 0 || x > max) throw bad(`Check the number: ${what}.`); return r2(x); };
async function positions(db) { try { const s = await db.doc('settings/payPositions').get(); const l = s.exists && (s.data() || {}).list; if (Array.isArray(l) && l.length) return l.filter((p) => p && p.id && p.label).map((p) => ({ id: String(p.id), label: String(p.label), qbClass: String(p.qbClass || p.label) })); } catch (e) { /* the usual list */ } return POSITIONS; }

/* One profile, checked and tidied. Throws with words an owner can act on. */
function clean(body, pos) {
  const ids = new Set((pos || POSITIONS).map((p) => p.id)); const b = body || {};
  const name = S.clean(b.name, 80); if (!name) throw bad('Whose profile is this? Add the name.');
  const key = fold(b.key || name); if (!key) throw bad('Whose profile is this? Add the name.');
  const payType = PAY_TYPES[b.payType] ? b.payType : ''; if (!payType) throw bad('Pick how this person is paid.');
  const cadence = CADENCES[b.cadence] ? b.cadence : 'semi';
  const allowed = [...new Set((Array.isArray(b.positions) ? b.positions : []).map(String).filter((p) => ids.has(p)))];
  const seen = new Set(); const hourly = [];
  (Array.isArray(b.hourly) ? b.hourly : []).forEach((h) => { if (!h || h.rate === '' || h.rate == null) return; const p = String(h.position || ''); if (!ids.has(p)) throw bad('An hourly rate needs a position.'); if (seen.has(p)) throw bad('One hourly rate per position.'); seen.add(p); hourly.push({ position: p, rate: money(h.rate, 1000, 'hourly rate') }); });
  const seenS = new Set(); const salary = [];
  (Array.isArray(b.salary) ? b.salary : []).forEach((h) => { if (!h || h.amount === '' || h.amount == null) return; const p = String(h.position || ''); if (!ids.has(p)) throw bad('A salary line needs its QuickBooks class.'); if (seenS.has(p)) throw bad('One salary line per QuickBooks class.'); seenS.add(p); salary.push({ position: p, amount: money(h.amount, 100000, 'salary') }); });
  if (payType === 'salary' && !salary.length) throw bad('A half-month salary needs at least one line.');
  const pv = b.privates || {}; const rules = [];
  (Array.isArray(pv.rules) ? pv.rules : []).slice(0, 20).forEach((r) => {
    if (!r || !MODES[r.mode]) return; const minutes = LENGTHS.includes(Number(r.minutes)) ? Number(r.minutes) : 0; const kind = KINDS[r.kind] ? r.kind : ''; const tier = TIERS[r.tier] ? r.tier : '';
    const rule = { label: S.clean(r.label, 60), minutes, kind, tier, minHours: money(r.minHours, 500, 'hours in the period'), mode: r.mode };
    if (r.mode === 'flat') { rule.perHour = money(r.perHour, 1000, 'amount per hour'); if (!rule.perHour) throw bad('A flat rule needs its amount per hour.'); }
    else { const p = Number(r.pct); if (!Number.isFinite(p) || p < 0 || p > 100) throw bad('A share is between 0 and 100.'); rule.pct = r2(p); }
    rules.push(rule); });
  const cm = pv.comped || {}; const comped = { m45: money(cm.m45, 1000, 'comped 45 minutes'), m60: money(cm.m60, 1000, 'comped 60 minutes'), perHour: money(cm.perHour, 1000, 'comped per hour') };
  const po = b.payout || {}; const passThrough = fold(po.passThrough || ''); if (passThrough && passThrough === key) throw bad('A person cannot pass through their own run.');
  const payout = { method: METHODS[po.method] ? po.method : '', payee: S.clean(po.payee, 80), qbAccount: ACCOUNTS[po.qbAccount] ? String(po.qbAccount) : '', passThrough, passRate: money(po.passRate, 1000, 'pass-through hourly rate') };
  return { key, name, email: S.clean(b.email, 120).toLowerCase(), active: b.active !== false, positions: allowed, payType, cadence, hourly, salary, privates: { rules, comped }, payout, note: S.clean(b.note, 300) };
}

/* What one private lesson pays, by the coach's rules. Pure: the engine of step 2 calls it for every lesson taught.
     lesson: { minutes, price (what was actually booked, in dollars), kind: 'private'|'semi'|'package', tier: 'legacy'|'new', comped: true for a 0 dollar family lesson }
     ctx:    { hours: private hours this coach taught in the period (for a volume rule) }
   Returns { coach: what the coach is paid, owedBack: what the coach owes ProWorld (reverse rule), rule, why }. */
function lessonPay(profile, lesson, ctx) {
  const pv = (profile && profile.privates) || {}; const l = lesson || {}; const min = Number(l.minutes) || 60; const hrs = min / 60; const price = Math.max(0, Number(l.price) || 0);
  if (l.comped || price === 0) { const c = pv.comped || {}; const pay = min === 45 && c.m45 ? c.m45 : min === 60 && c.m60 ? c.m60 : c.perHour ? c.perHour * hrs : 0; return { coach: r2(pay), owedBack: 0, rule: 'comped', why: pay ? 'Family or comped lesson: the flat amount on the profile.' : 'Family or comped lesson: no amount set.' }; }
  const hours = Number(ctx && ctx.hours) || 0;
  const rule = (pv.rules || []).find((r) => (!r.minutes || r.minutes === min) && (!r.kind || r.kind === (l.kind || 'private')) && (!r.tier || r.tier === (l.tier || 'new')) && (!r.minHours || hours >= r.minHours));
  if (!rule) return { coach: 0, owedBack: 0, rule: '', why: 'No rule fits this lesson.' };
  if (rule.mode === 'flat') return { coach: r2(rule.perHour * hrs), owedBack: 0, rule: rule.label || 'flat', why: `$${rule.perHour} an hour.` };
  if (rule.mode === 'reverse') return { coach: r2(price), owedBack: r2(price * rule.pct / 100), rule: rule.label || 'reverse', why: `Keeps the $${price}; owes ${rule.pct}% back.` };
  return { coach: r2(price * rule.pct / 100), owedBack: 0, rule: rule.label || 'share', why: `${rule.pct}% of the $${price} booked.` };
}

/* A starting profile from the rates on today's payroll page: shown, not saved. */
function fromOld(key, name, old) {
  const o = old || {}; const hourly = Number(o.hourly) > 0 ? [{ position: 'fullday', rate: r2(Number(o.hourly)) }] : [];
  const rules = Number(o.privPct) >= 0 && o.privPct != null ? [{ label: 'Privates', minutes: 0, kind: '', tier: '', minHours: 0, mode: 'pct', pct: r2(Number(o.privPct)) }] : [];
  return { key, name, email: '', active: true, positions: [], payType: 'hourly', cadence: 'semi', hourly, salary: [], privates: { rules, comped: { m45: 0, m60: 0, perHour: 0 } }, payout: { method: '', payee: '', qbAccount: '', passThrough: '', passRate: 0 }, note: '', draft: true };
}
/* What is still missing before this person can be paid from the profile (step 2 turns this into the badge). */
function missing(p) {
  if (!p || p.draft) return ['not saved yet']; if (p.payType === 'excluded') return []; const out = [];
  if (p.payType === 'hourly' && !p.hourly.length && !(p.privates.rules || []).length) out.push('no rate');
  if (p.payType === 'salary' && !p.salary.length) out.push('no salary line');
  if (!p.payout.method) out.push('pay method'); if (!p.payout.qbAccount) out.push('QuickBooks account');
  return out;
}

/* F-164 (Dec 22, 2026): one name per person on both payroll lists. The calendar knows a coach by a short name ("ET", "Test"); the staff
   list has the full one. Pay profiles showed the full name and "Payroll from the profiles" the short one, so two people looked missing. */
async function staffNames(db, keys) { const out = new Map(); try { (await db.collection('staff').get()).docs.forEach((d) => { const x = d.data() || {}; if (x.active === false) return; const name = S.clean(x.name, 80) || ''; if (!name) return; const ck = (keys || []).find((k) => CC.sameCoach(k, name)); if (ck && name.length > String(out.get(ck) || '').length) out.set(ck, name); }); } catch (e) { /* the short names stay */ } return out; }
/* Everybody who can have a profile: the coaches on the calendar, the people on the staff list, and anyone an owner added by name
   (a worker with no login). Owners only. */
async function list(db, who) {
  owner(who); const pos = await positions(db); const by = new Map();
  (await db.collection('payProfiles').get()).docs.forEach((d) => { const x = d.data() || {}; by.set(d.id, Object.assign({}, x, { key: d.id })); });
  let old = {}; try { const s = await db.doc('settings/payroll').get(); old = (s.exists && (s.data() || {}).coaches) || {}; } catch (e) { /* none */ }
  const people = new Map(); const add = (key, name, email, kind) => { if (!key || people.has(key)) return; people.set(key, { key, name, email: email || '', kind }); };
  try { const sc = await SCH.scope(db, { owner: true, keys: [] }); sc.all.forEach((c) => add(c.key, c.name, '', 'coach')); } catch (e) { /* the staff list still shows */ }
  try { (await db.collection('staff').get()).docs.forEach((d) => { const x = d.data() || {}; if (x.active === false) return; const name = S.clean(x.name, 80) || d.id; const ck = Array.from(people.keys()).find((k) => people.get(k).kind === 'coach' && CC.sameCoach(k, name)); const key = ck || fold(name); const had = people.get(key);   /* a coach on the calendar and the same person on the staff list are one row (Dec 21: they showed twice) */ if (had) { if (!had.email) had.email = d.id; if (ck && name.length > String(had.name || '').length) had.name = name; } else add(key, name, d.id, 'staff'); }); } catch (e) { /* the coaches still show */ }
  by.forEach((p, key) => add(key, p.name || key, p.email || '', 'added'));
  const rows = Array.from(people.values()).map((w) => { const p = by.get(w.key) || fromOld(w.key, w.name, old[w.key]); if (!p.email && w.email) p.email = w.email; return { key: w.key, name: p.name || w.name, kind: w.kind, saved: by.has(w.key), profile: p, missing: missing(p) }; })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { positions: pos, rows, words: { payTypes: PAY_TYPES, cadences: CADENCES, methods: METHODS, accounts: ACCOUNTS, modes: MODES, kinds: KINDS, tiers: TIERS, lengths: LENGTHS }, counts: { people: rows.length, saved: rows.filter((r) => r.saved).length, toFinish: rows.filter((r) => r.saved && r.missing.length).length } };
}
async function save(db, who, body) {
  owner(who); const pos = await positions(db); const p = clean(body && body.profile, pos);
  if (p.payout.passThrough) { const t = await db.doc('payProfiles/' + p.payout.passThrough).get(); if (!t.exists) throw bad('Save the profile of the person whose W-2 run carries this one first.'); }
  const rec = Object.assign({}, p, { by: who.email || '', at: CLOCK() });
  await db.doc('payProfiles/' + p.key).set(rec); return { ok: true, profile: rec, missing: missing(rec) };
}

module.exports = { staffNames, list, save, clean, lessonPay, missing, fromOld, positions, POSITIONS, PAY_TYPES, CADENCES, METHODS, ACCOUNTS, MODES, _clock: (f) => { CLOCK = f || (() => Date.now()); } };
