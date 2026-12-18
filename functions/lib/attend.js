'use strict';
/* The coach's roster on the phone (Plan R-014; owners, Dec 17, 2026: "the coaches mark attendance on their phone, through the app").
   One list per session of the day, built from who is enrolled for that day, with what the family already told the academy:
   "Not coming" stays on the list, greyed, and a make-up or extra session picked for the day is added.
   One tap marks Present, Late or Absent. The marks are kept in their own place (coachMarks), next to the attendance lists of the
   Admin page, which stay as they are; nothing here changes who holds the Admin page.
   Who sees what: a coach sees the sessions that have one of their own players in them; a director, an administrator and an owner
   see every session of the day. Inside a session shown, any player can be marked, because a coach on court has the whole group. */
const S = require('./stripe');
const CAL = require('./calendar');
const CC = require('./coachcal');
const SCHED = require('./schedule');

const MARKS = { present: 'Present', late: 'Late', absent: 'Absent' };
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const markId = (date, key, pid) => `${date}_${String(key).slice(0, 60)}_${pid}`.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 200);

async function build(db, who, date) {
  const r = await SCHED.rainSessions(db, date); const sc = await SCHED.scope(db, who);
  const roster = await CC.roster(db); const byId = new Map(roster.map((p) => [p.id, p]));
  const mineIs = (p) => !!p && [p.coach, p.coach2, p.coach3].some((c) => c && sc.keys.some((k) => CC.sameCoach(k, c)));
  let days = []; try { days = (await db.collection('familyDays').where('date', '==', r.date).get()).docs.map((d) => d.data() || {}); } catch (e) { days = []; }
  let marks = []; try { marks = (await db.collection('coachMarks').where('date', '==', r.date).get()).docs.map((d) => d.data() || {}); } catch (e) { marks = []; }
  const away = new Map(days.filter((d) => d.kind === 'away').map((d) => [d.player, d]));
  const extra = days.filter((d) => d.kind === 'makeup');
  const all = sc.level !== 'coach';
  const sessions = r._full.map((s) => {
    const players = s.players.map((p) => ({ id: p.id, name: p.name || '' }));
    /* a make-up or an extra session picked for today goes on the list of the child's own program hours */
    for (const x of extra) { const p = byId.get(x.player); if (!p || players.some((q) => q.id === p.id)) continue; const en = p.enroll || {}; const rs = CC.ranges((en.pbp && en.pbp.time) || en.time || ''); const fits = rs.length ? rs.some((t) => t[0] === s.start && t[1] === s.end) : false; if (fits) players.push({ id: p.id, name: p.name || '', extra: x.pack ? 'Extra session' : 'Make-up' }); }
    const rows = players.map((p) => { const a = away.get(p.id); const m = marks.find((k) => k.key === s.key && k.player === p.id);
      return { id: p.id, name: p.name, mine: mineIs(byId.get(p.id)), away: !!a, note: a ? 'Not coming (told the academy)' : p.extra || '', mark: m ? m.mark : '', by: m ? m.byName || '' : '' }; })
      .sort((x, y) => x.name.localeCompare(y.name));
    return { key: s.key, label: s.label, from: s.from, to: s.to, start: s.start, players: rows, marked: rows.filter((x) => x.mark).length, expected: rows.filter((x) => !x.away).length };
  }).filter((s) => all || s.players.some((p) => p.mine)).sort((a, b) => a.start - b.start);
  return { date: r.date, today: CAL.todayET(), level: sc.level, sessions, marks: MARKS };
}

async function roster(db, who, body) {
  const date = isDate(body && body.date) ? body.date : CAL.todayET();
  return build(db, who, date);
}

/* One tap. Only today's roster is marked (and yesterday's, for a coach who finishes late); a mark can be changed or taken off. */
async function mark(db, who, body, opts) {
  const today = (opts && opts.today) || CAL.todayET(); const date = isDate(body && body.date) ? body.date : today;
  if (date > today) throw S.err(400, 'date', 'Attendance is marked on the day.');
  if (date < CAL.addDays(today, -1)) throw S.err(400, 'date', 'That day is closed. Ask a director to correct it.');
  const m = String((body && body.mark) || '').toLowerCase(); if (m && !MARKS[m]) throw S.err(400, 'mark', 'Present, Late or Absent.');
  const view = await build(db, who, date); const ses = view.sessions.find((s) => s.key === String((body && body.key) || ''));
  if (!ses) throw S.err(404, 'session', 'That session is not on your roster.');
  const p = ses.players.find((x) => x.id === S.clean(body.player, 60)); if (!p) throw S.err(404, 'player', 'That player is not on this session.');
  const ref = db.doc('coachMarks/' + markId(date, ses.key, p.id));
  if (!m) { await ref.delete(); return { ok: true, player: p.id, mark: '' }; }
  await ref.set({ date, key: ses.key, session: ses.label, from: ses.from, to: ses.to, player: p.id, playerName: p.name, mark: m, away: p.away === true, by: who.email || '', byName: who.name || who.email || '', at: Date.now() });
  return { ok: true, player: p.id, mark: m, words: MARKS[m], by: who.name || who.email || '' };   // the roster shows "Marked by" at once, not only after a reload
}

/* What the coaches marked on their phone on one day, for the Admin attendance board (handover item 1, Dec 17, 2026).
   Read only: the board shows these marks next to its own list and never writes them. No contact details, names and marks only. */
async function marksOn(db, date) {
  const d = isDate(date) ? date : CAL.todayET();
  let rows = []; try { rows = (await db.collection('coachMarks').where('date', '==', d).get()).docs.map((x) => x.data() || {}); } catch (e) { rows = []; }
  const marks = rows.filter((m) => m && m.player && MARKS[m.mark])
    .map((m) => ({ player: m.player, name: m.playerName || '', mark: m.mark, words: MARKS[m.mark], session: m.session || '', from: m.from || '', to: m.to || '', away: m.away === true, by: m.byName || '', at: m.at || 0 }))
    .sort((a, b) => a.at - b.at);
  return { date: d, marks };
}

module.exports = { roster, mark, marksOn, MARKS, markId };
