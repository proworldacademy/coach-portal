'use strict';
/* THE WEEK BOARD, ON ITS OWN PAGE (/week; owners, Jan 1, 2027: "a whole separate link in our app, just with this feature alone, so we
   test this feature only"). A test next to the attendance that is in use: nothing here marks, bills, texts, posts or tells anybody.
   Two kinds of player in a session:
     - signed up: paid, waiver in, and it is one of the training days. They are in the session by themselves, as on the roster.
     - on the week board: the players a director sets by hand each week. Their days start empty; only the days put on the board count.
   For each player on the board the director keeps where the talk stands: to (not texted), wait (texted, no answer yet), part (some days
   are still open, ask again on a day), done (the week is set). Set by hand for now.
     weekBoards/group      { players: { <id>: { h: '9:30', gr: 'Girls', g: true for a guest, n: a guest's name } }, names: [{ n: 'Girls', h: '9:30' }] }        who is on the board, every week
     weekBoards/<Monday>   { p: { <id>: { st, a, d: [7 x { s: ['9:30'], m: '' | '?' | 'x' }] } },               the week of each of them
                             y: { '<day 0-6>_<session>': { c: { '8': [ids] }, g: { '8': 0 }, s: [{ g, k }], x: [ids], n: [ids], f: { at, by } } } }   the courts of a session
   Directors, administrators and owners only. */
const S = require('./stripe');
const CAL = require('./calendar');
const CC = require('./coachcal');
const SCHED = require('./schedule');
const COMP = require('./comp');
const PG = require('./program');

const SESSIONS = ['7:45', '9:30', '2:00', '4:00'];
const COURTS = ['S'].concat(Array.from({ length: 15 }, (_, i) => String(i + 1)));
const STATES = ['to', 'wait', 'part', 'done', 'g'];
const PER_COURT = 6;
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const may = (who) => { if (!(who && (who.owner || who.admin || who.director))) throw S.err(403, 'director', 'The week board is for directors and owners.'); };
const mondayOf = (date) => CAL.addDays(date, -((CAL.dow(date) + 6) % 7));
function weekOf(body) { const w = String((body && body.week) || ''); if (!w) return mondayOf(CAL.todayET()); if (!isDate(w) || CAL.dow(w) !== 1) throw S.err(400, 'week', 'A week starts on a Monday.'); return w; }
const slotOf = (start) => start < 8.75 ? '7:45' : start < 12 ? '9:30' : start < 15.5 ? '2:00' : '4:00';
function groupOf(p) { const t = `${PG.labelOf(p)} ${((p.enroll || {}).programName) || ''}`; if (/\b(u4|u8|u10|10u)\b|10\s*(&|and)\s*u|under\s*10|tots|(red|orange|green) ball/i.test(t)) return '10 & Under'; if (/after\s*school|u14/i.test(t)) return 'Afterschool'; if (/full\s*time|itf/i.test(t)) return 'Full Time'; return p.group === 'u10' ? '10 & Under' : p.group === 'as' ? 'Afterschool' : 'Full Time'; }
const otherSport = (p) => /soccer|fitness|mental/i.test(String((p.enroll || {}).programName || (p.enroll || {}).program || ''));
/* "Emma S", and as many more letters of the last name as it takes to tell two players apart */
function shortNames(list) {
  const cut = (n, k) => { const w = String(n || '').trim().split(/\s+/); return w.length < 2 ? w[0] || '?' : `${w[0]} ${w.slice(1).join(' ').slice(0, k)}`.trim(); };
  const out = new Map(); let left = list.slice();
  for (let k = 1; k <= 24 && left.length; k++) { const n = {}; left.forEach((p) => { const s = cut(p.name, k); n[s] = (n[s] || 0) + 1; }); const used = new Set(out.values()); left = left.filter((p) => { const s = cut(p.name, k); if (n[s] > 1 || used.has(s)) return true; out.set(p.id, s); return false; }); }
  left.forEach((p, i) => out.set(p.id, `${p.name} ${i + 2}`)); return out;
}
const read = async (db, id) => { const s = await db.doc('weekBoards/' + id).get(); return s.exists ? s.data() || {} : {}; };
async function coachNames(db) { let l = []; try { l = (await CC.coaches(db)).map((c) => c.name); } catch (e) { l = []; } try { (await db.collection('staff').get()).docs.forEach((d) => { const x = d.data() || {}; if (x.active === true && x.role === 'director' && x.name) { const f = String(x.name).trim().split(/\s+/)[0]; if (!l.some((n) => CC.sameCoach(n, f) || CC.sameCoach(f, n))) l.push(f); } }); } catch (e) { /* the coaches on the players */ } return [...new Set(l.filter(Boolean))].sort((a, b) => a.localeCompare(b)); }

/* who is in each session of the week without anybody adding them, and who said they are not coming */
async function signedUp(db, monday) {
  const dates = Array.from({ length: 7 }, (_, i) => CAL.addDays(monday, i)); const byId = new Map((await CC.roster(db)).map((p) => [p.id, p]));
  let fam = []; try { fam = (await db.collection('familyDays').where('date', '>=', dates[0]).where('date', '<=', dates[6]).get()).docs.map((d) => d.data() || {}); } catch (e) { fam = []; }
  const days = [];
  for (const date of dates) {
    const row = { date, closed: '', in: {}, off: [], start: {} }; SESSIONS.forEach((s) => { row.in[s] = []; }); const off = SCHED.dayOff(date); if (off) row.closed = off.label;
    const mine = fam.filter((f) => f.date === date); const booked = new Set(mine.filter((f) => f.kind === 'book').map((f) => f.player)); row.off = [...new Set(mine.filter((f) => f.kind === 'away').map((f) => f.player))];
    for (const s of (await SCHED.rainSessions(db, date))._full) for (const q of s.players) { const p = byId.get(q.id); if (p && PG.bySession(p) && !booked.has(p.id)) continue; const k = slotOf(s.start), l = row.in[k]; if (!l.includes(q.id)) l.push(q.id); if (!row.start[k]) row.start[k] = s.from; }   /* sessions come sorted by their hour: the first one names it (Saturday starts at 9:00) */
    for (const f of mine.filter((x) => x.kind === 'makeup' || x.kind === 'book')) { const p = byId.get(f.player); if (!p || otherSport(p)) continue; const en = p.enroll || {}; const r = CC.rangesOn(en, ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][CAL.dow(date)]); if (!r.length) continue; const l = row.in[slotOf(r[0][0])]; if (!l.includes(p.id)) l.push(p.id); }
    days.push(row);
  }
  return days;
}
async function get(db, who, body) {
  may(who); const week = weekOf(body); const roster = (await CC.roster(db)).filter((p) => p.name && !otherSport(p)); const short = shortNames(roster);
  const [days, group, now, last, coaches] = [await signedUp(db, week), await read(db, 'group'), await read(db, week), await read(db, CAL.addDays(week, -7)), await coachNames(db)];
  return { week, thisWeek: mondayOf(CAL.todayET()), today: CAL.todayET(), days, coaches,
    roster: roster.map((p) => Object.assign({ id: p.id, name: p.name, short: short.get(p.id), group: groupOf(p) }, Number(p.utr) > 0 ? { utr: Number(p.utr) } : {}, COMP.labelOf(p) ? { free: COMP.labelOf(p).toLowerCase() } : {})).sort((a, b) => a.name.localeCompare(b.name)),
    group: group.players || {}, names: Array.isArray(group.names) ? group.names : null, p: now.p || {}, y: now.y || {}, last: last.p || {}, rev: `${Number(group.rev) || 0}.${Number(now.rev) || 0}`, byName: now.byName || '' };
}
async function rev(db, who, body) { may(who); const week = weekOf(body); const [g, w] = [await read(db, 'group'), await read(db, week)]; return { rev: `${Number(g.rev) || 0}.${Number(w.rev) || 0}` }; }

/* Save only what changed, so two directors can work on the same week: one entry per player, one per session of a day. */
async function save(db, who, body) {
  may(who); const week = weekOf(body); const now = mondayOf(CAL.todayET()); if (week < CAL.addDays(now, -7) || week > CAL.addDays(now, 28)) throw S.err(400, 'week', 'Only this week and the next ones can be changed.');
  const known = new Set((await CC.roster(db)).map((p) => p.id)); const ok = (id) => known.has(id) || /^g:[^/]{1,60}$/.test(id); const names = await coachNames(db); const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
  const group = {}; for (const [id, v] of Object.entries(obj(body.group)).slice(0, 300)) { if (!ok(id)) continue; group[id] = v ? Object.assign({ h: SESSIONS.includes(v.h) ? v.h : '9:30' }, v.gr ? { gr: S.clean(v.gr, 30) } : {}, v.g || id.startsWith('g:') ? { g: true } : {}, id.startsWith('g:') ? { n: S.clean(v.n || id.slice(2), 60) } : {}) : null; }
  const p = {}; for (const [id, v] of Object.entries(obj(body.p)).slice(0, 300)) { if (!ok(id) || !v) continue; const d = Array.isArray(v.d) ? v.d : [];
    p[id] = { st: STATES.includes(v.st) ? v.st : 'to', a: Number.isInteger(v.a) && v.a >= 0 && v.a < 7 ? v.a : null, d: Array.from({ length: 7 }, (_, i) => { const x = obj(d[i]); const m = ['?', 'x'].includes(x.m) ? x.m : ''; return { s: m ? [] : SESSIONS.filter((s) => Array.isArray(x.s) && x.s.includes(s)), m }; }), by: who.name || who.email || '', at: Date.now() }; }
  const y = {}; for (const [k, v] of Object.entries(obj(body.y)).slice(0, 28)) { const m = /^([0-6])_(\d{1,2}:\d{2})$/.exec(k); if (!m || !SESSIONS.includes(m[2])) continue; if (!v) { y[k] = null; continue; }   /* back to filling by itself */ const seen = new Set(); const c = {}, g = {}; const segs = (Array.isArray(obj(v).s) ? v.s : []).slice(0, 20).map((s) => ({ g: S.clean(obj(s).g, 30), k: (Array.isArray(obj(s).k) ? s.k : []).filter((n) => names.includes(n)).slice(0, 8) }));
    COURTS.forEach((n) => { const l = (Array.isArray(obj(obj(v).c)[n]) ? v.c[n] : []).map(String).filter((id) => { if (!ok(id) || seen.has(id)) return false; seen.add(id); return true; }).slice(0, PER_COURT); if (l.length) c[n] = l; const i = obj(obj(v).g)[n]; if (Number.isInteger(i) && segs[i]) g[n] = i; });
    y[k] = { c, g, s: segs, x: (Array.isArray(obj(v).x) ? v.x : []).map(String).filter(ok).slice(0, 60), by: who.name || who.email || '', at: Date.now() };
    if (Array.isArray(obj(v).n)) y[k].n = v.n.map(String).filter(ok).slice(0, 120); if (obj(v).f) y[k].f = { at: Date.now(), by: who.name || who.email || '' }; }   /* n: did not come; f: the final list was saved (a test, nobody is told) */
  const nm = obj(body.m).names; const list = Array.isArray(nm) ? nm.slice(0, 20).map((x) => ({ n: S.clean(obj(x).n, 30), h: SESSIONS.includes(obj(x).h) ? x.h : '9:30' })).filter((x) => x.n) : null;   // the groups the directors made: Girls, Boys...
  const gref = db.doc('weekBoards/group'), wref = db.doc('weekBoards/' + week); let out = '';
  await db.runTransaction(async (t) => {
    const gs = await t.get(gref), ws = await t.get(wref); const G = gs.exists ? gs.data() || {} : {}, W = ws.exists ? ws.data() || {} : {}; let gr = Number(G.rev) || 0, wr = Number(W.rev) || 0;
    if (Object.keys(group).length || list) { const pl = Object.assign({}, G.players || {}, group); Object.keys(pl).forEach((id) => { if (!pl[id]) delete pl[id]; }); gr++; t.set(gref, { players: pl, ...(list || G.names ? { names: list || G.names } : {}), rev: gr, at: Date.now(), byName: who.name || who.email || '' }); }
    if (Object.keys(p).length || Object.keys(y).length) { wr++; Object.keys(y).forEach((k) => { const was = ((W.y || {})[k] || {}).f; if (y[k] && y[k].f && was) y[k].f = was; }); const ny = Object.assign({}, W.y || {}, y); Object.keys(ny).forEach((k) => { if (!ny[k]) delete ny[k]; }); t.set(wref, { week, p: Object.assign({}, W.p || {}, p), y: ny, rev: wr, at: Date.now(), by: who.email || '', byName: who.name || who.email || '' }); }
    out = `${gr}.${wr}`;
  });
  return { ok: true, rev: out };
}
module.exports = { get, save, rev, shortNames, slotOf, groupOf, mondayOf, SESSIONS };
