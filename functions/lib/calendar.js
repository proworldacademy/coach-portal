/* ProWorld billing calendar — training days, break weeks, proration.
   Pure functions over the rules in billing-rules.json (the same rules the backend page shows).
   Dates are 'YYYY-MM-DD' strings in the academy's own calendar (America/New_York); no Date-object time zones involved. */
'use strict';
const RULES = require('../billing-rules.json');

const TZ = 'America/New_York';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;                       // m is 0-based
function parts(s) { const [y, m, d] = String(s).split('-').map(Number); return { y, m: m - 1, d }; }
function dow(s) { const { y, m, d } = parts(s); return new Date(Date.UTC(y, m, d)).getUTCDay(); }
function daysInMonth(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); }
function addDays(s, n) { const { y, m, d } = parts(s); const t = new Date(Date.UTC(y, m, d + n)); return ymd(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()); }
function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

/* Today's date in the academy's time zone, from a JS Date (defaults to now). */
function todayET(now) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  return f.format(now || new Date());   // en-CA gives YYYY-MM-DD
}
/* Unix seconds for a wall-clock time in the academy's time zone (DST-safe). */
function unixET(s, hour, minute) {
  const { y, m, d } = parts(s);
  let guess = Date.UTC(y, m, d, hour || 0, minute || 0);
  for (let i = 0; i < 2; i++) {                                                   // converge on the right offset (DST edges)
    const off = tzOffsetMinutes(guess);
    guess = Date.UTC(y, m, d, hour || 0, minute || 0) - off * 60000;
  }
  return Math.floor(guess / 1000);
}
function tzOffsetMinutes(utcMs) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = {}; for (const x of f.formatToParts(new Date(utcMs))) p[x.type] = x.value;
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - utcMs) / 60000);
}
/* 'YYYY-MM-DD' in the academy's time zone for a unix timestamp. */
/* the first day a camp day can still be bought for: today until 9:00 AM Florida time (camp starts at 9), then tomorrow */
function firstCampDay(now) { now = now || new Date(); const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(now)); const t = todayET(now); return h >= 9 ? addDays(t, 1) : t; }
function dateOfUnixET(unix) { return todayET(new Date(unix * 1000)); }

/* ── the rules ── */
function inTerm(s) { return RULES.terms.some((t) => s >= t.from && s <= t.to); }
function inBreak(s) { return RULES.breaks.some((b) => s >= b.from && s <= b.to); }
function isTrainingDay(s) {
  const w = dow(s);
  if (w === 0 || w === 6) return false;
  if (!inTerm(s) || inBreak(s)) return false;
  return !(RULES.closed_days || []).includes(s);
}
function weekdaysIn(y, m) { let n = 0; for (let d = 1; d <= daysInMonth(y, m); d++) { const w = dow(ymd(y, m, d)); if (w && w < 6) n++; } return n; }
function trainingDaysIn(y, m, fromDay) { let n = 0; for (let d = fromDay || 1; d <= daysInMonth(y, m); d++) if (isTrainingDay(ymd(y, m, d))) n++; return n; }
/* What a month costs (owners, Dec 17, 2026: "just calculate everything per month"). A month is charged whole (since Dec 20, 2026 with
   two exceptions, November and December: see inProratedBreak below): a spring-break week takes nothing off, and a family away for a week settles it with Admin. Only the summer (and the days
   before a term's first season) is not charged: a month cut by it is price × weekdays charged ÷ weekdays, in whole dollars, as before.
   A late start in a whole month pays the calendar days left, the start day counted (Q39): price × days left ÷ days in the month, to the cent. */
/* owners, Dec 20, 2026: January to May are full months. The summer stops the training on its first day, but it takes days off the price only
   from `billing_from` on (June 1, 2027): May is billed whole. */
function inSummer(s) { return RULES.breaks.some((b) => b.billing === 'not charged' && s >= (b.billing_from || b.from) && s <= b.to); }
/* Owner, Dec 20, 2026 (replaces "a month is charged whole" for two months only): November is prorated for the Thanksgiving week and
   December for the Christmas break, by the share of weekdays: price × training weekdays ÷ weekdays of the month. Every other month
   stays whole (January too, though the break runs into it). The dates are different every year: they come from the Palm Beach
   school calendar, written in billing-rules.json as each break's from/to; a break names the month it is taken out of in
   `prorated_in` (1 to 12). Nothing here knows a date or a number of days. */
const offFor = (b, s) => Array.isArray(b.prorated_in) && b.prorated_in.includes(parts(s).m + 1);
function inProratedBreak(s) { return RULES.breaks.some((b) => s >= b.from && s <= b.to && offFor(b, s)); }
function isBillDay(s) { const w = dow(s); return w !== 0 && w !== 6 && !inSummer(s) && !inProratedBreak(s); }
function billDaysIn(y, m, fromDay) { let n = 0; for (let d = fromDay || 1; d <= daysInMonth(y, m); d++) if (isBillDay(ymd(y, m, d))) n++; return n; }
function monthChargeCents(priceCents, y, m, fromDay) {
  const from = fromDay || 1; const bd = billDaysIn(y, m, 1), wk = weekdaysIn(y, m);
  if (!bd) return 0;
  if (bd < wk) return Math.round((priceCents / 100) * billDaysIn(y, m, from) / wk) * 100;          // a month the summer cuts: as before
  if (from <= 1) return priceCents;
  const dim = daysInMonth(y, m); return Math.round(priceCents * (dim - from + 1) / dim);
}
function breaksIn(y, m) { const a = ymd(y, m, 1), z = ymd(y, m, daysInMonth(y, m)); return RULES.breaks.filter((b) => b.from <= z && b.to >= a); }
function firstTrainingDay(from) { let s = from; for (let i = 0; i < 400; i++) { if (isTrainingDay(s)) return s; s = addDays(s, 1); } return null; }
function nextFirst(s) { const { y, m } = parts(s); return ymd(m === 11 ? y + 1 : y, (m + 1) % 12, 1); }
function monthLabel(y, m) { return MONTHS_LONG[m] + ' ' + y; }
const summerIn = (y, m) => breaksIn(y, m).filter((b) => (b.billing === 'not charged' && ymd(y, m, daysInMonth(y, m)) >= (b.billing_from || b.from)) || (Array.isArray(b.prorated_in) && b.prorated_in.includes(m + 1)));   // every break that takes days off this month's price
function monthNote(y, m) {
  const bd = billDaysIn(y, m, 1), wk = weekdaysIn(y, m);
  if (bd === wk) return '';
  if (bd === 0) return summerIn(y, m).map((b) => b.label).join(' + ') + ' — no tuition';
  return bd + ' of ' + wk + ' weekdays · ' + summerIn(y, m).map((b) => b.label.toLowerCase()).join(' + ') + ' off';
}
/* The factor and credit for a month: full price minus the training-day charge. */
function monthFactor(y, m) { const td = billDaysIn(y, m, 1), wk = weekdaysIn(y, m); return { trainingDays: td, weekdays: wk, factor: td / wk }; }
function monthCreditCents(priceCents, y, m) { return priceCents - monthChargeCents(priceCents, y, m, 1); }

/* The first-month quote for a monthly plan that starts on `start` (YYYY-MM-DD).
   Returns the one-time amount due now (remaining training days of the start month), the anchor (the next 1st) and the words for the receipt. */
function firstMonthQuote(priceCents, start) {
  const s = firstTrainingDay(start);
  if (!s) return { ok: false, reason: 'No training days scheduled from ' + start + '.' };
  const { y, m, d } = parts(s);
  const lateStart = s > firstTrainingDay(ymd(y, m, 1));                           // later than the month's own first training day
  const from = lateStart ? d : 1;                                                 // a start on the month's first training day pays the month
  const wk = weekdaysIn(y, m), full = billDaysIn(y, m, 1), td = billDaysIn(y, m, from), dim = daysInMonth(y, m);
  const cents = monthChargeCents(priceCents, y, m, from);
  const cut = full < wk;                                                          // a month the summer cuts
  const prorated = cut || lateStart;
  const note = !prorated ? '' : cut ? td + ' of ' + wk + ' weekdays' + (lateStart ? ', from ' + MONTHS[m] + ' ' + d : '') + ', ' + summerIn(y, m).map((b) => b.label.toLowerCase()).join(' + ') + ' off'
    : (dim - d + 1) + ' of ' + dim + ' days, from ' + MONTHS[m] + ' ' + d;
  const label = MONTHS_LONG[m] + ' tuition' + (note ? ' (prorated: ' + note + ')' : '');
  const monthFirst = ymd(y, m, 1);
  const anchor = nextFirst(s);
  const an = parts(anchor);
  const nextCents = monthChargeCents(priceCents, an.y, an.m, 1);
  const nextNote = monthNote(an.y, an.m);
  return { ok: true, start: s, startMonth: { y, m }, trainingDays: td, weekdays: wk, fullTrainingDays: full, cents, label, note, lateStart,
    monthFirst, monthFirstUnix: unixET(monthFirst, 6, 0), anchor, anchorUnix: unixET(anchor, 6, 0),
    next: { date: anchor, cents: nextCents, note: nextNote, label: MONTHS[an.m] + ' 1' } };
}
/* What a plan's invoice dated `date` (a 1st) should charge: the month's training days, counted from the plan's start when the start falls in that month. */
function firstChargeCents(priceCents, date, start) {
  const p = parts(date); let from = 1;
  if (start) { const st = parts(start); if (st.y === p.y && st.m === p.m && start > firstTrainingDay(ymd(p.y, p.m, 1))) from = st.d; }
  return monthChargeCents(priceCents, p.y, p.m, from);
}

module.exports = { cutsIn: summerIn, inProratedBreak, RULES, TZ, MONTHS, MONTHS_LONG, ymd, parts, dow, daysInMonth, addDays, cmp, todayET, firstCampDay, unixET, dateOfUnixET, tzOffsetMinutes,
  isTrainingDay, isBillDay, billDaysIn, inTerm, inBreak, weekdaysIn, trainingDaysIn, monthChargeCents, monthCreditCents, monthFactor, breaksIn, firstTrainingDay, nextFirst, monthLabel, monthNote, firstMonthQuote, firstChargeCents };
