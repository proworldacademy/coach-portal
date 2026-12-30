'use strict';
/* The payroll engine (payroll plan, step 2 of 3; approved Dec 21, 2026). It reads the pay profiles (lib/payprofile.js) and works out a
   pay period: one row per worker, split by QuickBooks class. Owners only. Nothing is paid from here and nothing is sent to Gusto or
   QuickBooks: this is the sheet the owners pay from, and a CSV for QuickBooks.

     privateCheckins/<coach>_<date>_<start>   { key, date, start, mark: 'in' | 'rain', by, at }   what happened to a private lesson.
                        A family-booked lesson marked "Lesson done" counts as checked in. A rain-out is not paid. A lesson of a past day
                        with no mark is counted as taught (a coach is not left unpaid for a missing tap) and is listed as "not confirmed".
     payPeriods/<from>_<to>                   { from, to, lockedBy, lockedAt, data }   a period marked paid: the sheet as it stood, frozen.
                        Later edits to the calendar, the lessons or the rates never rewrite it.
     players/<id>.legacyRate                  true = this client pays the coach's legacy price (set by an owner).

   Rules, as the owners gave them:
     - A coach is paid for every lesson taught, whether or not the client has paid; the unpaid ones are listed for the front desk.
     - A worker whose pay runs through another person's W-2: their lines get 25% on top, class by class; the total is divided by the
       payee's hourly rate and rounded UP to a whole hour; each class line is rounded to a whole dollar and the difference from the
       rounding goes on the Maintenance line. */
const S = require('./stripe');
const CAL = require('./calendar');
const CC = require('./coachcal');
const PP = require('./payprofile');
const CH = require('./coachhours');
const { fold, isDate, DOW3 } = CC;

let CLOCK = () => Date.now();
let TODAY = () => CAL.todayET();
const r2 = (n) => Math.round(n * 100) / 100;
const owner = (who) => { if (!who || !who.owner) throw S.err(403, 'owner', 'Payroll is for the owners.'); };
const PRIV_CLASS = 'Private Lessons';
const GROUP_POS = { ft: 'fullday', as: 'afterschool', u10: 'u10', tour: 'tour', camp: 'camps', campers: 'camps' };
const TOP_UP = 0.25;
const ckId = (key, date, start) => `${key}_${date}_${String(start).replace('.', 'h')}`;
const lastDay = (date) => { const [y, m] = date.split('-').map(Number); return `${date.slice(0, 8)}${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };
const daysOf = (from, to) => { const out = []; for (let d = from; d <= to && out.length < 100; d = CAL.addDays(d, 1)) out.push(d); return out; };
function range(body) { const from = String((body && body.from) || ''), to = String((body && body.to) || ''); if (!isDate(from) || !isDate(to) || to < from) throw S.err(400, 'dates', 'Pick the first and the last day.'); if (daysOf(from, to).pop() !== to) throw S.err(400, 'dates', 'A pay period is at most 100 days.'); return { from, to }; }
/* which kind of period this is: the first half, the second half, a whole month, or something else */
function kindOf(from, to) { const d1 = from.slice(8), sameMonth = from.slice(0, 7) === to.slice(0, 7), end = lastDay(from); if (sameMonth && d1 === '01' && to.slice(8) === '15') return 'a'; if (sameMonth && d1 === '16' && to === end) return 'b'; if (sameMonth && d1 === '01' && to === end) return 'm'; return 'x'; }

/* The academy hours of one coach on one day, split by position (from the group of the players on the coach's name). */
function academySplit(players, key, cal, date) {
  const mine = players.filter((p) => [p.coach, p.coach2, p.coach3].some((c) => c && CC.sameCoach(key, c)));
  const dk = CC.dayKind(date); if (!dk.sessions) return {};                                   // a closed day, a Sunday, a break: no academy hours
  const hoursOf = (list) => { const by = CC.academyHours(list, key); const rs = (by[DOW3[CAL.dow(date)]] || []).map(([a, b]) => [a, dk.until != null ? Math.min(b, dk.until) : b]).filter((x) => x[1] > x[0]); const off = ((cal && cal.off) || []).filter((o) => o && o.date === date); let h = 0;
    rs.forEach(([a, b]) => { let cut = 0; CC.merge(off.map((o) => [Math.max(a, Number(o.start)), Math.min(b, Number(o.end))]).filter((x) => x[1] > x[0])).forEach((x) => { cut += x[1] - x[0]; }); h += (b - a) - cut; }); return h; };
  const total = hoursOf(mine); if (!total) return {};
  const groups = [...new Set(mine.map((p) => GROUP_POS[String(p.group || '').toLowerCase()] || 'fullday'))]; const part = {}; let sum = 0;
  groups.forEach((g) => { const h = hoursOf(mine.filter((p) => (GROUP_POS[String(p.group || '').toLowerCase()] || 'fullday') === g)); if (h > 0) { part[g] = h; sum += h; } });
  const out = {}; Object.keys(part).forEach((g) => { out[g] = total * part[g] / sum; }); return out;   // two groups at the same hour share that hour
}

/* Every private lesson of one coach in the period, with its price, whether the client paid, and what happened to it. */
async function lessonsOf(ctx, key, from, to) {
  const out = []; const today = ctx.today;
  (ctx.state.privates || []).forEach((x) => { if (!x || !isDate(x.date) || x.date < from || x.date > to || !CC.sameCoach(key, x.coach)) return;
    const ch = x.cid ? (ctx.state.charges || []).find((c) => c && c.id === x.cid) : null; if (ch && ch.status === 'void') return; const pack = x.billed === 'pack';
    out.push({ id: x.id || '', src: 'desk', date: x.date, start: Number(x.start), minutes: Math.round((Number(x.dur) || 1) * 60), price: r2(Number(x.price) || (ch ? Number(ch.amount) || 0 : 0)), kind: pack ? 'package' : x.semi ? 'semi' : 'private', comped: x.billed === 'comp' || x.comp === true, paid: pack || (ch ? ch.status === 'paid' : false), pid: x.pid || '', done: false }); });
  ctx.family.forEach((x) => { if (x.key !== key || x.status === 'canceled' || !isDate(x.date) || x.date < from || x.date > to) return; const start = Number(x.start); if (out.some((o) => o.date === x.date && o.start === start)) return;
    const cents = Number((x.bill && x.bill.cents) != null ? x.bill.cents : x.cents) || 0; out.push({ id: x.id, src: 'family', date: x.date, start, minutes: Number(x.dur) || 60, price: r2(cents / 100), kind: x.semi ? 'semi' : x.pack || x.fromPack ? 'package' : 'private', comped: x.comp === true, paid: !!(x.bill && x.bill.state === 'paid') || x.paid === true, pid: x.player || '', playerName: x.playerName || '', done: x.status === 'done' }); });
  out.forEach((l) => { const p = ctx.byId.get(l.pid); l.player = l.playerName || (p && p.name) || ''; delete l.playerName; l.tier = (p && p.legacyRate === true) || /^removed-l-/.test(String(l.pid || '')) ? 'legacy' : 'new';   // removed-l-: a client on the old price who deleted the account (lib/closing.js)
   
    const m = ctx.checkins.get(ckId(key, l.date, l.start)); l.mark = m === 'rain' ? 'rain' : (m === 'in' || l.done) ? 'in' : '';
    l.state = l.mark === 'rain' ? 'rain' : l.date > today ? 'booked' : l.mark === 'in' ? 'taught' : 'unconfirmed';   // unconfirmed = a past lesson nobody marked: paid as taught, and shown
    if (!l.price && l.kind !== 'package') l.comped = true; });
  return out.sort((a, b) => (a.date + String(a.start).padStart(5, '0')).localeCompare(b.date + String(b.start).padStart(5, '0')));
}

/* The pass-through sum for one payee: the covered workers' lines, 25% on top of each, the total rounded up to a whole hour of the
   payee's rate, each line to a whole dollar, the rounding difference on Maintenance. Pure. */
function passThrough(lines, rate, maintLabel) {
  const by = new Map(); lines.forEach((l) => { if (!(l.total > 0)) return; by.set(l.cls, (by.get(l.cls) || 0) + l.total * (1 + TOP_UP)); });
  const sum = Array.from(by.values()).reduce((n, v) => n + v, 0); if (!sum) return { hours: 0, gross: 0, lines: [], sum: 0 };
  if (!(rate > 0)) return { hours: 0, gross: 0, lines: [], sum: r2(sum), noRate: true };
  const hours = Math.ceil(r2(sum) / rate - 1e-9); const gross = r2(hours * rate); const out = Array.from(by.entries()).map(([cls, v]) => ({ cls, total: Math.round(v) }));
  const left = r2(gross - out.reduce((n, l) => n + l.total, 0)); const label = maintLabel || 'Maintenance';
  if (left) { const m = out.find((l) => l.cls === label); if (m) m.total = r2(m.total + left); else out.push({ cls: label, total: left }); }
  return { hours, gross, lines: out, sum: r2(sum) };
}

async function build(db, from, to) {
  const today = TODAY(); const kind = kindOf(from, to); const monthFrom = from.slice(0, 8) + '01';
  const pos = await PP.positions(db); const cls = (id) => (pos.find((p) => p.id === id) || { qbClass: id || 'Other' }).qbClass; const maint = cls('maintenance');
  const profiles = new Map(); (await db.collection('payProfiles').get()).docs.forEach((d) => profiles.set(d.id, Object.assign({}, d.data() || {}, { key: d.id })));
  const st = await db.doc('backend/state').get(); const state = st.exists ? (st.data() || {}) : {};
  const players = await CC.roster(db); const byId = new Map(); try { (await db.collection('players').get()).docs.forEach((d) => byId.set(d.id, Object.assign({ id: d.id }, d.data() || {}))); } catch (e) { players.forEach((p) => byId.set(p.id, p)); }
  const family = []; try { (await db.collection('familyPrivates').get()).docs.forEach((d) => family.push(Object.assign({ id: d.id }, d.data() || {}))); } catch (e) { /* none */ }
  const checkins = new Map(); try { (await db.collection('privateCheckins').where('date', '>=', monthFrom).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.date <= to) checkins.set(d.id, x.mark); }); } catch (e) { /* none */ }
  const extras = []; try { (await db.collection('payExtras').where('date', '>=', monthFrom).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.date <= to) extras.push(Object.assign({ id: d.id }, x)); }); } catch (e) { /* none */ }
  /* timesheets (step 3): approved shifts not yet paid, of this period, plus late ones carried over from a period already marked paid */
  const shifts = []; try { (await db.collection('shifts').where('date', '>=', CAL.addDays(monthFrom, -70)).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.date <= to && !x.paidIn && x.status !== 'rejected') shifts.push(Object.assign({ id: d.id }, x)); }); } catch (e) { /* none */ }
  const shiftIds = [];
  const hoursCtx = await CH.load(db, CAL.addDays(monthFrom, -1), to);   // the posted court sheets and the rain calls of the period (step 4)
  const ctx = { today, state, family, byId, checkins };
  /* everybody: the coaches on the calendar, and every saved profile */
  const people = new Map(); let coaches = []; try { coaches = await CC.coaches(db); } catch (e) { coaches = []; }
  const full = await PP.staffNames(db, coaches.map((c) => c.key));                              // F-164: the same name as on Pay profiles
  coaches.forEach((c) => { const fn = full.get(c.key); people.set(c.key, { key: c.key, name: fn && fn.length > String(c.name || '').length ? fn : c.name, coach: true }); });
  profiles.forEach((p, key) => { const had = people.get(key); if (had) had.name = p.name || had.name; else if (p.active !== false) people.set(key, { key, name: p.name || key, coach: false }); });

  const rows = []; const unpaid = [];
  for (const w of people.values()) {
    const p = profiles.get(w.key) || null; const excluded = !!p && p.payType === 'excluded';
    const monthly = !!p && p.cadence === 'monthly'; const wait = monthly && kind === 'a';            // a monthly worker is paid at month end, for the whole month
    const f = monthly && kind === 'b' ? monthFrom : from; const days = daysOf(f, to);
    const line = new Map(); const L = (c) => { if (!line.has(c)) line.set(c, { cls: c, hours: 0, base: 0, privates: 0, extras: 0, total: 0, notes: [] }); return line.get(c); };
    const missing = []; let hours = 0, ahead = 0;
    /* a person who logged a shift in the period is paid from their approved shifts; a coach who logged none is still read from the calendar */
    const sh = wait ? [] : shifts.filter((x) => x.key === w.key && ((x.date >= f && x.date <= to) || (x.carry === true && x.date < f))); const tsMode = sh.length > 0 || !w.coach; const pendingShifts = sh.filter((x) => x.status === 'submitted').length;
    sh.filter((x) => x.status === 'approved').forEach((x) => { const h = Number(x.hours) || 0; if (!h) return; hours += h; const l = L(cls(x.position)); l.hours = r2(l.hours + h); shiftIds.push(x.id); if (x.carry === true && x.date < f && !l.notes.includes('Includes late shifts from an earlier period')) l.notes.push('Includes late shifts from an earlier period');
      if (p && p.payType === 'hourly') { const rate = (p.hourly.find((y) => y.position === x.position) || p.hourly[0] || {}).rate; if (rate > 0) l.base = r2(l.base + h * rate); else if (!missing.includes('hourly rate')) missing.push('hourly rate'); } });
    /* academy hours, by position; hours after today are what is scheduled and are not paid yet */
    let fromSheet = 0;
    if (w.coach && !tsMode) { const cal = await CC.calDoc(db, w.key); const by = {}; const mineP = players.filter((q) => [q.coach, q.coach2, q.coach3].some((c) => c && CC.sameCoach(w.key, c)));
      days.forEach((d) => { CH.dayRanges(hoursCtx, mineP, w.key, cal, d).forEach((x) => { const h = x.end - x.start; if (d > today) ahead += h; else { by[x.position] = (by[x.position] || 0) + h; if (x.from === 'sheet') fromSheet += h; } }); });
      Object.keys(by).forEach((g) => { const h = Number(by[g]) || 0; if (!(h > 0)) return; hours += h; const l = L(cls(g)); l.hours += h;   /* F-164: hours are rounded once, at the end, as in the old table (rounding each class first gave 581.76 for 581.75) */
        if (p && p.payType === 'hourly') { const rate = (p.hourly.find((x) => x.position === g) || p.hourly[0] || {}).rate; if (rate > 0) l.base = r2(l.base + h * rate); else if (!missing.includes('hourly rate')) missing.push('hourly rate'); } }); }
    /* salary: the lines of the profile for a half month; twice that for a whole month */
    if (p && p.payType === 'salary') { const times = kind === 'm' || (monthly && kind === 'b') ? 2 : (kind === 'a' || kind === 'b') ? 1 : 0;
      p.salary.forEach((s) => { const l = L(cls(s.position)); l.base = r2(l.base + s.amount * times); if (times) l.notes.push(times === 2 ? 'Salary, whole month' : 'Salary, half month'); });
      if (!times && p.salary.length) missing.push('salary: pick a half month or a whole month'); }
    /* private lessons */
    const lessons = wait ? [] : await lessonsOf(ctx, w.key, f, to); const counted = lessons.filter((l) => l.state === 'taught' || l.state === 'unconfirmed');
    const privHours = r2(counted.reduce((n, l) => n + l.minutes / 60, 0)); let owedBack = 0; let noRule = 0;
    counted.forEach((l) => { const pay = p ? PP.lessonPay(p, l, { hours: privHours }) : { coach: 0, owedBack: 0, rule: '', why: 'No profile.' }; l.pay = pay.coach; l.owedBack = pay.owedBack; l.why = pay.why; if (!pay.rule || (pay.rule === 'comped' && !pay.coach)) noRule++;
      const pl = L(PRIV_CLASS); pl.privates = r2(pl.privates + pay.coach); owedBack = r2(owedBack + pay.owedBack);
      if (!l.paid && !l.comped && l.price > 0) unpaid.push({ coach: w.name, key: w.key, date: l.date, player: l.player, minutes: l.minutes, price: l.price, src: l.src, state: l.state }); });
    if (counted.length && !p) missing.push('no profile'); else if (noRule) missing.push(noRule === 1 ? 'no rule for 1 lesson' : `no rule for ${noRule} lessons`);
    if (owedBack) L(PRIV_CLASS).notes.push(`Owes ProWorld $${owedBack} back (its own invoice line)`);
    /* adjustments (extras) approved for the period */
    const mine = wait ? [] : extras.filter((x) => x.key === w.key && x.date >= f && x.status === 'approved'); const firstRate = p && p.hourly[0] ? p.hourly[0].rate : 0;
    mine.forEach((x) => { const c = x.cls ? cls(x.cls) : (p && p.positions[0] ? cls(p.positions[0]) : 'Other'); const amt = Number(x.amount) ? Number(x.amount) : (Number(x.hours) || 0) * ((p && (p.hourly.find((h) => h.position === x.cls) || {}).rate) || firstRate);
      const l = L(c); l.extras = r2(l.extras + amt); l.notes.push(`${x.label}${x.reason ? ' (' + x.reason + ')' : ''}`); if (!Number(x.amount) && Number(x.hours) && !amt) missing.push('rate for extra hours'); });
    const lines = Array.from(line.values()).map((l) => Object.assign(l, { hours: r2(l.hours), total: r2(l.base + l.privates + l.extras) })).filter((l) => l.hours || l.total || l.notes.length);
    const worked = hours > 0 || counted.length > 0 || mine.length > 0 || pendingShifts > 0; const total = r2(lines.reduce((n, l) => n + l.total, 0));
    if (worked && !p && !missing.includes('no profile')) missing.push('no profile');
    if (p && !excluded && worked) { if (!p.payout.method) missing.push('pay method'); if (!p.payout.qbAccount) missing.push('QuickBooks account'); }
    const status = excluded ? 'excluded' : wait ? 'month-end' : (worked || total) && (missing.some((m) => /rate|rule|profile|salary/.test(m)) || (worked && !total && !(p && p.payType === 'salary'))) ? 'missing' : total > 0 ? 'ready' : 'zero';
    if (!p && !worked) continue;                                                              // somebody with no profile and nothing in the period is not on the sheet
    hours = r2(hours);
    rows.push({ key: w.key, name: w.name, status, missing, excluded, pendingShifts, hoursFrom: hours ? (tsMode ? 'timesheet' : fromSheet >= hours - 0.01 ? 'court sheets' : fromSheet > 0 ? 'court sheets and calendar' : 'calendar') : '', payType: p ? p.payType : '', cadence: p ? p.cadence : '', hours: r2(hours), aheadHours: r2(ahead), privates: counted.length, privateHours: privHours, booked: lessons.filter((l) => l.state === 'booked').length, rain: lessons.filter((l) => l.state === 'rain').length, unconfirmed: counted.filter((l) => l.state === 'unconfirmed').length,
      owedBack, lines, total, toPay: excluded ? 0 : total, via: '', pass: null, payout: p ? { method: p.payout.method, payee: p.payout.payee || p.name || w.name, qbAccount: p.payout.qbAccount, passThrough: p.payout.passThrough, passRate: p.payout.passRate } : { method: '', payee: w.name, qbAccount: '', passThrough: '', passRate: 0 },
      lessons: lessons.map((l) => ({ date: l.date, start: l.start, minutes: l.minutes, player: l.player, pid: l.pid, price: l.price, kind: l.kind, tier: l.tier, comped: l.comped, paid: l.paid, state: l.state, pay: l.pay || 0, owedBack: l.owedBack || 0, why: l.why || '' })) });
  }
  /* pass-through: the covered workers are paid inside the payee's W-2 run */
  const byPayee = new Map(); rows.forEach((r) => { const t = r.payout.passThrough; if (t && !r.excluded && r.total > 0) { if (!byPayee.has(t)) byPayee.set(t, []); byPayee.get(t).push(r); } });
  byPayee.forEach((covered, payeeKey) => { let payee = rows.find((r) => r.key === payeeKey); const prof = profiles.get(payeeKey);
    if (!payee) { payee = { key: payeeKey, name: (prof && prof.name) || payeeKey, status: 'ready', missing: [], excluded: false, payType: prof ? prof.payType : '', cadence: prof ? prof.cadence : '', hours: 0, aheadHours: 0, privates: 0, privateHours: 0, booked: 0, rain: 0, unconfirmed: 0, owedBack: 0, lines: [], total: 0, toPay: 0, via: '', pass: null, payout: prof ? { method: prof.payout.method, payee: prof.payout.payee || prof.name, qbAccount: prof.payout.qbAccount, passThrough: '', passRate: 0 } : { method: '', payee: payeeKey, qbAccount: '', passThrough: '', passRate: 0 }, lessons: [] }; rows.push(payee); }
    const rate = Number((covered.find((r) => r.payout.passRate > 0) || { payout: {} }).payout.passRate) || 0; const all = []; covered.forEach((r) => r.lines.forEach((l) => all.push({ cls: l.cls, total: l.total })));
    const pt = passThrough(all, rate, maint); const names = covered.map((r) => r.name).join(', ');
    if (pt.noRate) { covered.forEach((r) => { r.status = 'missing'; r.missing.push('pass-through hourly rate'); }); return; }
    payee.pass = { from: covered.map((r) => r.name), hours: pt.hours, rate, gross: pt.gross, sum: pt.sum };
    pt.lines.forEach((l) => payee.lines.push({ cls: l.cls, hours: 0, base: 0, privates: 0, extras: l.total, total: l.total, notes: [`Pass-through for ${names}: 25% on top, ${pt.hours} h at $${rate}`], pass: true }));
    payee.total = r2(payee.total + pt.gross); if (!payee.excluded) payee.toPay = payee.total; if (payee.status === 'zero') payee.status = 'ready';
    covered.forEach((r) => { r.via = payee.name; r.toPay = 0; r.status = 'through'; }); });
  rows.sort((a, b) => a.name.localeCompare(b.name));
  const paying = rows.filter((r) => !r.excluded); const sum = (fn) => r2(paying.reduce((n, r) => n + fn(r), 0));
  unpaid.sort((a, b) => a.date.localeCompare(b.date));
  return { from, to, today, kind, rows, unpaid, unpaidTotal: r2(unpaid.reduce((n, u) => n + u.price, 0)),
    warn: rows.filter((r) => r.status === 'missing').map((r) => ({ name: r.name, missing: r.missing })),
    shiftIds, pendingShifts: rows.reduce((n, r) => n + (r.pendingShifts || 0), 0),
    totals: { hours: sum((r) => r.hours), privateHours: sum((r) => r.privateHours), toPay: sum((r) => r.toPay), owedBack: sum((r) => r.owedBack) }, open: to >= today };
}

/* the sheet of a period: the frozen one once it is marked paid, else worked out now */
async function sheet(db, from, to) {
  const lock = await db.doc(`payPeriods/${from}_${to}`).get();
  if (lock.exists) { const x = lock.data() || {}; return Object.assign({}, x.data || {}, { locked: true, lockedBy: x.lockedBy || '', lockedAt: x.lockedAt || 0 }); }
  return Object.assign(await build(db, from, to), { locked: false });
}
async function period(db, who, body) { owner(who); const { from, to } = range(body); return sheet(db, from, to); }
/* Mark a period paid: the sheet is frozen as it stands. A period that is not over, or that still has somebody with hours and no rate, is not locked. */
async function lock(db, who, body) {
  owner(who); const { from, to } = range(body); const ref = db.doc(`payPeriods/${from}_${to}`);
  if ((await ref.get()).exists) throw S.err(409, 'locked', 'This period is already marked paid.');
  const data = await build(db, from, to);
  if (to >= data.today) throw S.err(400, 'open', 'This period is not over yet. Mark it paid from the day after it ends.');
  if (data.warn.length && body.anyway !== true) throw S.err(400, 'missing', `${data.warn.length === 1 ? data.warn[0].name + ' has' : data.warn.length + ' people have'} hours or lessons and no rate. Finish the profile first, or lock anyway.`);
  if (data.pendingShifts && body.anyway !== true) throw S.err(400, 'pending', `${data.pendingShifts} shift${data.pendingShifts === 1 ? ' is' : 's are'} still waiting to be approved. Approve or reject ${data.pendingShifts === 1 ? 'it' : 'them'} first, or lock anyway: a shift approved later is carried into the next period.`);
  const rec = { from, to, lockedBy: who.email || '', lockedAt: CLOCK(), data }; await ref.set(rec);
  for (const id of data.shiftIds || []) { try { await db.doc('shifts/' + id).set({ paidIn: `${from}_${to}` }, { merge: true }); } catch (e) { /* the frozen sheet is the record */ } }
  /* a shift of this period that was not approved in time is paid in the next one */
  try { for (const d of (await db.collection('shifts').where('date', '>=', from).get()).docs) { const x = d.data() || {}; if (x.date <= to && !x.paidIn && x.status !== 'rejected' && x.carry !== true) await db.doc('shifts/' + d.id).set({ carry: true }, { merge: true }); } } catch (e) { /* it is flagged when it is approved */ }
  return Object.assign({}, data, { locked: true, lockedBy: rec.lockedBy, lockedAt: rec.lockedAt });
}
/* One row per worker and QuickBooks class. */
function csv(d) {
  const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; const METH = PP.METHODS; const period = `${d.from} to ${d.to}`;
  const head = ['Period', 'Coach', 'Payee / QB Vendor', 'Pay Method', 'QB Account', 'QB Class', 'Hours', 'Hourly / Salary', 'Private Pay', 'Extras', 'Total to Pay', 'Notes'];
  const out = [head.join(',')];
  d.rows.forEach((r) => { if (r.excluded) return; const note = r.via ? `Paid through ${r.via}` : r.status === 'missing' ? `Check: ${r.missing.join(', ')}` : '';
    (r.lines.length ? r.lines : [{ cls: '', hours: 0, base: 0, privates: 0, extras: 0, total: 0, notes: [] }]).forEach((l) => out.push([q(period), q(r.name), q(r.payout.payee), q(METH[r.payout.method] || ''), q(r.payout.qbAccount), q(l.cls), l.hours || 0, l.base || 0, l.privates || 0, l.extras || 0, r.via ? 0 : l.total, q([note].concat(l.notes || []).filter(Boolean).join('; '))].join(','))); });
  return out.join('\n');
}
/* What happened to a private lesson: taught, or rained out. The coach of the lesson, a director, an admin or an owner. */
async function checkin(db, who, body) {
  const date = String((body && body.date) || ''); const start = Number(body && body.start); const mark = body && body.mark;
  if (!isDate(date) || !Number.isFinite(start)) throw S.err(400, 'lesson', 'Which lesson?'); if (!['in', 'rain', ''].includes(mark)) throw S.err(400, 'mark', 'Taught, or rain out.');
  if (date > TODAY()) throw S.err(400, 'date', 'Mark it once the day has come.');
  const sc = await require('./schedule').scope(db, who); const key = fold((body && body.coach) || sc.own || ''); if (!key) throw S.err(404, 'coach', 'Which coach?');
  if (!sc.keys.includes(key)) throw S.err(403, 'coach', 'A coach marks their own lessons.');
  if (!(who.owner) && (await db.collection('payPeriods').where('to', '>=', date).get()).docs.some((d) => (d.data() || {}).from <= date)) throw S.err(409, 'locked', 'That pay period is already marked paid. Tell an owner.');
  const ref = db.doc('privateCheckins/' + ckId(key, date, start));
  if (!mark) { await ref.delete(); return { ok: true, mark: '' }; }
  await ref.set({ key, date, start, mark, by: who.email || '', at: CLOCK() }); return { ok: true, mark };
}
async function marksOf(db, key, from, to) { const out = {}; try { (await db.collection('privateCheckins').where('key', '==', key).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.date >= from && x.date <= to) out[`${x.date}|${x.start}`] = x.mark; }); } catch (e) { /* none */ } return out; }
/* The legacy price mark on a client (an owner). */
async function legacy(db, who, body) {
  owner(who); const id = S.clean(body && body.player, 120); if (!id) throw S.err(400, 'player', 'Which player?'); const ref = db.doc('players/' + id); if (!(await ref.get()).exists) throw S.err(404, 'player', 'Not found.');
  await ref.set({ legacyRate: body.on === true, legacyRateBy: who.email || '', legacyRateAt: CLOCK() }, { merge: true }); return { ok: true, on: body.on === true };
}

module.exports = { sheet, period, lock, csv, checkin, marksOf, legacy, build, passThrough, kindOf, academySplit, PRIV_CLASS, _clock: (f) => { CLOCK = f || (() => Date.now()); }, _today: (f) => { TODAY = f || (() => CAL.todayET()); } };
