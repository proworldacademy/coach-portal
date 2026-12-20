/* R-046 (Plan, Section 2): the progress timeline of one child, by age.
   "13 and Full Time is performance-focused (stats, goals, match notes, UTR, video analysis); playful elements and badges only
   for U8 and U10." (Lorenzo, Dec 16, 2026: serious for the older players.)
   Built from what the academy already writes down: the coach's weekly notes, the reports sent to the family, the attendance
   marks and the day the child started. Nothing is invented: match notes, UTR and video have no data in the app yet, so they
   are not shown until they exist. Pure: no reads here, the route hands the data in. */
'use strict';
const PLAY = new Set(['tots', 'u10path', 'u10adv']); const PERFORM = new Set(['fulltime', 'itf']);
const STEPS = [1, 10, 25, 50, 100, 200];
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
function ageOn(dob, today) { if (!isDate(dob) || !isDate(today)) return null; let a = Number(today.slice(0, 4)) - Number(dob.slice(0, 4)); if (today.slice(5) < dob.slice(5)) a--; return a >= 0 && a < 100 ? a : null; }
/* which look the child gets: the program decides first, the age when the program does not */
function modeOf(program, dob, today) { if (PERFORM.has(program)) return 'perform'; if (PLAY.has(program)) return 'play'; const a = ageOn(dob, today); if (a != null && a >= 13) return 'perform'; if (a != null && a <= 10) return 'play'; return 'plain'; }
const daysAgo = (today, n) => { const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };

function build(x) {
  x = x || {}; const today = x.today; const mode = modeOf(x.program, x.dob, today);
  const marks = (x.marks || []).filter((m) => m && isDate(m.date) && m.date <= today).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const came = marks.filter((m) => m.mark === 'present' || m.mark === 'late'); const missed = marks.filter((m) => m.mark === 'absent' && m.away !== true);
  const d30 = daysAgo(today, 30), d90 = daysAgo(today, 90);
  const c90 = came.filter((m) => m.date >= d90).length, m90 = missed.filter((m) => m.date >= d90).length;
  const notes = (x.notes || []).filter((n) => n && isDate(n.week)); const reports = (x.reports || []).filter((r) => r && isDate(r.date));
  const stats = { sessions: came.length, last30: came.filter((m) => m.date >= d30).length, rate90: c90 + m90 >= 4 ? Math.round(100 * c90 / (c90 + m90)) : null, notes: notes.length, since: isDate(x.joined) ? x.joined : (marks[0] ? marks[0].date : '') };
  const items = [];
  for (const n of notes) { const t = cut(n.win || n.worked || n.next, 220); if (t) items.push({ date: n.week, kind: 'note', title: n.win ? 'A win' : 'Coach note', text: t, coach: n.coach || '' }); }
  for (const r of reports) items.push({ date: r.date, kind: 'report', title: r.title || 'Player report', text: cut((r.focus || [])[0] || ((r.notes || [])[0] || {}).text || '', 220), coach: r.coach || '' });
  const reached = []; for (const s of STEPS) if (came.length >= s) reached.push({ n: s, date: came[s - 1].date });
  for (const r of reached) items.push({ date: r.date, kind: 'step', title: r.n === 1 ? 'First session' : r.n + ' sessions', text: mode === 'play' ? (r.n === 1 ? 'The first day on court.' : 'High five!') : '' });
  if (stats.since && !reached.some((r) => r.n === 1 && r.date === stats.since)) items.push({ date: stats.since, kind: 'start', title: 'Started at ProWorld', text: '' });
  items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const out = { mode, level: x.level || '', stats, items: items.slice(0, 40) };
  if (mode === 'play') {
    const wins = notes.filter((n) => String(n.win || '').trim()).sort((a, b) => String(a.week).localeCompare(String(b.week)));
    out.badges = [
      { id: 's1', name: 'First session', got: came.length >= 1 }, { id: 's10', name: '10 sessions', got: came.length >= 10 }, { id: 's25', name: '25 sessions', got: came.length >= 25 }, { id: 's50', name: '50 sessions', got: came.length >= 50 },
      { id: 'w1', name: 'First win', got: wins.length >= 1 }, { id: 'w5', name: '5 wins', got: wins.length >= 5 }];
    const next = STEPS.find((s) => s > came.length); out.nextBadge = next ? { name: next === 1 ? 'First session' : next + ' sessions', left: next - came.length } : null;
  }
  if (mode === 'perform') {
    const goals = []; for (const n of notes.slice().sort((a, b) => String(b.week).localeCompare(String(a.week)))) { const g = cut(n.next, 160); if (g && !goals.some((y) => y.text.toLowerCase() === g.toLowerCase())) goals.push({ text: g, week: n.week }); if (goals.length >= 3) break; }
    out.goals = goals; const last = reports.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    out.scores = last && last.scores && Object.keys(last.scores).length ? { date: last.date, values: last.scores } : null;
  }
  return out;
}
module.exports = { build, modeOf, ageOn, STEPS };
