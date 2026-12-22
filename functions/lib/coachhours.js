'use strict';
/* A coach's academy hours on a day (Dec 22, 2026; payroll step 4, asked by the owners): where they come from, in this order.
     1. THE POSTED COURT SHEET. When the day's list was posted in Admin, Attendance, the coaches named on each session's sheet are the
        coaches who worked it: their hours are that session's hours. Nothing to type, and a coach who covered for somebody is paid.
     2. THE CALENDAR, for a day with no posted sheet: the sessions of the players on the coach's name, as before.
     3. THE RAIN CALL (plan R-020). The coach who calls the rain out says what the coaches worked: the full shift, part of it (so many
        hours), or nothing. The session's hours are cut to that for every coach on it, so the families' make-ups, the alert and the
        coaches' pay all come from the same call. A rain call made before Dec 22 has no such answer and pays the full session.
   No academy hours on a closed day, a Sunday or inside a break; a half day stops at its hour. Read only: nothing is written here. */
const CAL = require('./calendar');
const CC = require('./coachcal');
const { isDate, DOW3 } = CC;

const r2 = (n) => Math.round(n * 100) / 100;
const GROUP_POS = { ft: 'fullday', as: 'afterschool', u10: 'u10', tour: 'tour', camp: 'camps', campers: 'camps' };
const posOfGroup = (g) => GROUP_POS[String(g || '').toLowerCase()] || 'fullday';
/* the sessions of the court sheets in Admin, Attendance (the same list as backend/index.html SESSIONS) and the position each is paid as.
   The two soccer sessions have no position on the pay profiles yet, so they are not read from the sheet. */
const SHEET_SESS = { ft1: { start: 7.5, end: 9.5, position: 'fullday' }, ft2: { start: 9.5, end: 12, position: 'fullday' }, pm2: { start: 14, end: 16, position: 'fullday' }, as: { start: 16, end: 19, position: 'afterschool' }, u10: { start: 16.5, end: 18, position: 'u10' } };

/* ranges minus cuts: [[a,b],...] with every [s,e] taken out */
function subtract(ranges, cuts) {
  let out = ranges.map((x) => x.slice());
  cuts.forEach(([s, e]) => { if (!(e > s)) return; const next = []; out.forEach(([a, b]) => { if (e <= a || s >= b) { next.push([a, b]); return; } if (s > a) next.push([a, s]); if (e < b) next.push([e, b]); }); out = next; });
  return out.filter((x) => x[1] - x[0] > 0.001);
}
/* what a rain call takes off a session: the part the coaches did not work */
function rainCut(call) {
  const s = Number(call.start), e = Number(call.end); const c = call.coach || null; if (!c || !Number.isFinite(s) || !(e > s)) return null;
  const paid = c.mode === 'zero' ? 0 : c.mode === 'partial' ? Math.max(0, Math.min(Number(c.hours) || 0, e - s)) : e - s;
  return paid >= e - s ? null : [s + paid, e];
}
async function load(db, from, to) {
  const sheets = new Map(); const rain = new Map();
  try { const st = await db.doc('backend/state').get(); const att = (st.exists && (st.data() || {}).attendance) || {};
    Object.keys(att).forEach((k) => { const sh = att[k] || {}; const def = SHEET_SESS[sh.sid]; if (!def || !sh.posted || !isDate(sh.date) || sh.date < from || sh.date > to) return; if (!sheets.has(sh.date)) sheets.set(sh.date, []); sheets.get(sh.date).push({ sid: sh.sid, start: def.start, end: def.end, position: def.position, coaches: (Array.isArray(sh.coaches) ? sh.coaches : []).map(String) }); }); } catch (e) { /* the calendar is used */ }
  /* a court sheet a coach posted from the Coach Portal counts the same way (lib/courtsheet.js) */
  try { (await db.collection('courtSheets').where('date', '>=', from).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.date > to || !x.posted || !(Number(x.end) > Number(x.start)) || !(x.coaches || []).length) return; if (!sheets.has(x.date)) sheets.set(x.date, []); sheets.get(x.date).push({ sid: 'coach', start: Number(x.start), end: Number(x.end), position: x.position || 'fullday', coaches: x.coaches.map(String) }); }); } catch (e) { /* none */ }
  try { (await db.collection('rainCalls').where('date', '>=', from).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.date > to) return; const cut = rainCut(x); if (!cut) return; if (!rain.has(x.date)) rain.set(x.date, []); rain.get(x.date).push(cut); }); } catch (e) { /* no rain calls */ }
  return { sheets, rain };
}
/* The coach's academy ranges of one day: [{ position, start, end, from: 'sheet' | 'calendar' }]. `mine` = the players on the coach's name. */
function dayRanges(L, mine, key, cal, date) {
  const dk = CC.dayKind(date); if (!dk.sessions) return [];
  const cap = (list) => list.map(([a, b]) => [a, dk.until != null ? Math.min(b, dk.until) : b]).filter((x) => x[1] > x[0]);
  const rain = (L && L.rain.get(date)) || []; const posted = (L && L.sheets.get(date)) || []; const out = [];
  if (posted.length) {
    posted.filter((s) => s.coaches.some((c) => CC.sameCoach(key, c))).sort((a, b) => a.start - b.start).forEach((s) => {
      const taken = out.map((o) => [o.start, o.end]); subtract(subtract(cap([[s.start, s.end]]), rain), taken).forEach(([a, b]) => out.push({ position: s.position, start: r2(a), end: r2(b), from: 'sheet' })); });
    return out;
  }
  const off = ((cal && cal.off) || []).filter((o) => o && o.date === date).map((o) => [Number(o.start), Number(o.end)]);
  const groups = new Map(); mine.forEach((p) => { const g = posOfGroup(p.group); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p); });
  Array.from(groups.entries()).sort((a, b) => b[1].length - a[1].length).forEach(([g, list]) => {
    const rs = cap((CC.academyHours(list, key)[DOW3[CAL.dow(date)]] || []).map((x) => x.slice())); const taken = out.map((o) => [o.start, o.end]);
    subtract(subtract(subtract(rs, off), rain), taken).forEach(([a, b]) => out.push({ position: g, start: r2(a), end: r2(b), from: 'calendar' })); });
  return out.sort((a, b) => a.start - b.start);
}

module.exports = { load, dayRanges, subtract, rainCut, posOfGroup, SHEET_SESS };
