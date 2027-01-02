'use strict';
/* THE WEEK BOARD, ON ITS OWN PAGE (/week; owners, Jan 1, 2027: "a whole separate link in our app, just with this feature alone, so we
   test this feature only"). A test next to the attendance that is in use: nothing here marks, bills, texts, posts or tells anybody.
   THE MASTER BOARD decides who is in the schedule (Antonio, Jan 1, 2027, 5:25 PM: "whatever is there represents in the schedule"): the groups,
   their coaches and their players. A player in no group is in no session. For a group marked `a` the days come from the sign-ups (paid, waiver
   in, training day) until somebody changes that player's week; for the others (ITF Pro) every week starts empty and is filled by hand.
   Where the talk with a player stands: to (not texted), wait (no answer yet), part (some days open, ask again on a day), done (the week is set).
     weekBoards/master       { players: { <id>: { gr: 'Girls ITF Pro', co: 'Lorenzo', g: true for a guest, n: a guest's name } },
                               names: [{ n: the group, h: the usual time, c: [coaches], a: days from the sign-ups }] }
                               of a player also: k: 'p' | 'f' | 'g' (player, free, guest), c2: second coach, n: the name as corrected on this board,
                               aw: { f: first day away, t: last day away, '' = nobody knows yet }
     weekBoards/g<Monday>    the groups as they were from that week until the next copy: a week that is over shows the groups of then
                               nt: a pointer about the player that stays ("needs clay")
     weekBoards/m<Monday>    { b: { '<day>_<session>|<court>': { r: 'rent' | 'fix' | 'hold', n: who or why } },   courts that are not ours then
                               t: { <id>: a pointer for this week only },
                               nm: { <id>: the name then }, p: { <id>: { st, a, d: [7 x { s: ['9:30', '2:00'], m: '' | '?' | 'x' }] } },     only the weeks set by hand
                               y: { '<day 0-6>_<session>': { c: { '8': [ids] }, g: { '8': 0 }, s: [{ g, k }], x: [ids], n: [ids], w: [ids], f: { at, by } } } }
   The first try of the board (weekBoards/group, weekBoards/<Monday>) is kept as it was and not read any more: everything was started again.
   For everybody who holds the Coach Portal. */
const S = require('./stripe');
const CAL = require('./calendar');
const CC = require('./coachcal');
const SCHED = require('./schedule');
const COMP = require('./comp');
const PG = require('./program');

const SESSIONS = ['7:45', '9:30', '2:00', '4:00'];
const COURTS = ['S'].concat(Array.from({ length: 15 }, (_, i) => String(i + 1)));
const STATES = ['to', 'wait', 'no', 'part', 'done', 'g'];   // no = no answer, stuck (Lorenzo, Jan 1, 2027)
const AHEAD = 53;   // weeks that can be planned from today
const PER_COURT = 6;
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const may = (who) => { if (!(who && who.email)) throw S.err(403, 'team', 'The week board is for the coaches.'); };   // the route already asks for the Coach Portal
const GROUPS = [{ n: 'Girls ITF Pro', h: '9:30', c: [], a: false }, { n: 'Boys ITF Pro', h: '7:45', c: [], a: false }, { n: 'Under 14', h: '4:00', c: [], a: true }, { n: 'After School', h: '4:00', c: [], a: true }, { n: '10 & Under', h: '4:00', c: [], a: true }];
const mondayOf = (date) => CAL.addDays(date, -((CAL.dow(date) + 6) % 7));
function weekOf(body) { const w = String((body && body.week) || ''); if (!w) return mondayOf(CAL.todayET()); if (!isDate(w) || CAL.dow(w) !== 1) throw S.err(400, 'week', 'A week starts on a Monday.'); return w; }
const slotOf = (start) => start < 8.75 ? '7:45' : start < 12 ? '9:30' : start < 15.5 ? '2:00' : '4:00';
function groupOf(p) { const t = `${PG.labelOf(p)} ${((p.enroll || {}).programName) || ''}`; if (/\b(u4|u8|u10|10u)\b|10\s*(&|and)\s*u|under\s*10|tots|(red|orange|green) ball/i.test(t)) return '10 & Under'; if (/u14|under\s*14/i.test(t)) return 'Under 14'; if (/after\s*school/i.test(t)) return 'After School'; if (/full\s*time|itf/i.test(t)) return 'Full Time'; return p.group === 'u10' ? '10 & Under' : p.group === 'as' ? 'After School' : 'Full Time'; }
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
/* A week that is over keeps the groups it had: the newest copy that is not younger than the week, or the oldest there is. */
async function groupsOf(db, week, master) {
  if (week >= mondayOf(CAL.todayET())) return master; let old = []; try { old = (await db.collection('weekBoards').where('kind', '==', 'g').get()).docs.map((d) => d.data() || {}); } catch (e) { old = []; }
  const l = old.concat([Object.assign({}, master, { week: master.wk || week })]).sort((a, b) => String(a.week).localeCompare(String(b.week))); return l.filter((x) => x.week <= week).pop() || l[0];
}
async function get(db, who, body) {
  may(who); const week = weekOf(body); const over = week < mondayOf(CAL.todayET()); const master = await read(db, 'master'); const group = await groupsOf(db, week, master); const mine = group.players || {};
  const [days, now, last, coaches] = [await signedUp(db, week), await read(db, 'm' + week), await read(db, 'm' + CAL.addDays(week, -7)), await coachNames(db)];
  const roster = (await CC.roster(db)).filter((p) => p.name && !otherSport(p)).map((p) => ((mine[p.id] || {}).n ? Object.assign({}, p, { name: mine[p.id].n }) : p));
  if (over) { const have = new Set(roster.map((p) => p.id)); Object.entries(Object.assign({}, group.nm || {}, now.nm || {})).forEach(([id, name]) => { if (!have.has(id) && name) roster.push({ id, name, left: true }); }); }   /* a player who left since then is still in the weeks he played */
  const short = shortNames(roster);
  return { week, thisWeek: mondayOf(CAL.todayET()), today: CAL.todayET(), days, coaches,
    roster: roster.map((p) => Object.assign({ id: p.id, name: p.name, short: short.get(p.id), group: p.left ? 'Left' : groupOf(p) }, p.coach ? { coach: S.clean(p.coach, 40) } : {}, Number(p.utr) > 0 ? { utr: Number(p.utr) } : {}, !p.left && COMP.labelOf(p) ? { free: COMP.labelOf(p).toLowerCase() } : {})).sort((a, b) => a.name.localeCompare(b.name)),
    group: group.players || {}, names: Array.isArray(group.names) ? group.names : GROUPS, p: now.p || {}, y: now.y || {}, b: now.b || {}, t: now.t || {}, last: last.p || {}, rev: `${Number(master.rev) || 0}.${Number(now.rev) || 0}`, byName: now.byName || '' };
}
async function rev(db, who, body) { may(who); const week = weekOf(body); const [g, w] = [await read(db, 'master'), await read(db, 'm' + week)]; return { rev: `${Number(g.rev) || 0}.${Number(w.rev) || 0}` }; }

/* WHO HAS THE SAME NOTE OPEN (Antonio, Jan 2, 2027). Each open notes page says it is there every 2 seconds; who was silent for 12 seconds is gone.
   weekBoards/live { u: { <screen>: { n, e, k: '<Monday>|<day>_<session>', v: what is written and not finished, w: writing now, at } } }. Nothing here is the schedule. */
const QUIET = 12000;
async function live(db, who, body) {
  may(who); const week = weekOf(body); const m = /^[0-6]_(\d{1,2}:\d{2})$/.exec(String(body.slot || '')); const id = String(body.id || ''); if (!m || !SESSIONS.includes(m[1]) || !/^[a-z0-9]{6,12}$/.test(id)) throw S.err(400, 'slot', 'Which note?');
  const k = `${week}|${body.slot}`, now = Date.now(), ref = db.doc('weekBoards/live'); const mine = { n: S.clean(who.name || who.email, 40), e: String(who.email).toLowerCase(), k, v: String(body.v || '').slice(0, 3000), w: body.w === true, at: now };
  let scr = {}; const u = await db.runTransaction(async (t) => {
    const s = await t.get(ref); const doc = s.exists ? s.data() || {} : {}; const all = doc.u || {}; scr = Object.assign({}, doc.scr || {}); const was = all[id]; const out = {}; Object.entries(all).forEach(([i, x]) => { if (i !== id && now - x.at < QUIET) out[i] = x; });
    if (body.off !== true) out[id] = mine; const same = was && body.off !== true && was.k === k && was.v === mine.v && was.w === mine.w && now - was.at < 5000;
    const sc = S.clean(body.scr || '', 200); if (sc) { const kind = /iphone/i.test(String(body.dev || '')) ? 'iphone' : 'other'; scr[kind] = { s: sc, at: now }; }   /* the sizes a phone reports, to find the empty strip under the menu (Jan 2, 2027); no name in it */
    if (!same || sc) t.set(ref, { u: out, scr }); return out;
  });
  const r = await rev(db, who, { week }); return { rev: r.rev, l: Object.entries(u).filter(([i, x]) => i !== id && x.k === k).map(([, x]) => Object.assign({ n: x.n.split(' ')[0], v: x.v, w: x.w }, x.e === mine.e ? { me: true } : {})).slice(0, 6), ...(who.owner && body.look ? { scr } : {}) };
}

/* Save only what changed, so two directors can work on the same week: one entry per player, one per session of a day. */
async function save(db, who, body) {
  may(who); const week = weekOf(body); const now = mondayOf(CAL.todayET()); if (week < CAL.addDays(now, -7) || week > CAL.addDays(now, 7 * AHEAD)) throw S.err(400, 'week', 'Only last week, this week and the next ones can be changed.');
  const before = week < now ? (await read(db, 'm' + week)).nm || {} : {}; const known = new Map((await CC.roster(db)).map((p) => [p.id, p.name])); Object.entries(before).forEach(([id, n]) => { if (!known.has(id)) known.set(id, n); }); const ok = (id) => known.has(id) || /^g:.{1,60}$/.test(id); const names = await coachNames(db); const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
  const group = {}; for (const [id, v] of Object.entries(obj(body.group)).slice(0, 400)) { if (!ok(id)) continue; const aw = obj(v && v.aw); group[id] = v ? Object.assign({ gr: S.clean(v.gr, 30) }, v.co && names.includes(v.co) ? { co: v.co } : {}, v.c2 && v.c2 !== v.co && names.includes(v.c2) ? { c2: v.c2 } : {}, ['p', 'f', 'g'].includes(v.k) ? { k: v.k } : {}, S.clean(v.nt || '', 160) ? { nt: S.clean(v.nt, 160) } : {}, isDate(aw.f) ? { aw: { f: aw.f, t: isDate(aw.t) && aw.t >= aw.f ? aw.t : '' } } : {}, id.startsWith('g:') ? { g: true, n: S.clean(v.n || id.slice(2), 60) } : S.clean(v.n || '', 60) ? { n: S.clean(v.n, 60) } : {}) : null; }
  const p = {}; for (const [id, v] of Object.entries(obj(body.p)).slice(0, 400)) { if (!v && /^.{1,90}$/.test(id)) { p[id] = null; continue; } if (!ok(id) || !v) continue; const d = Array.isArray(v.d) ? v.d : [];
    p[id] = { st: STATES.includes(v.st) ? v.st : 'to', a: Number.isInteger(v.a) && v.a >= 0 && v.a < 7 ? v.a : null, d: Array.from({ length: 7 }, (_, i) => { const x = obj(d[i]); const m = ['?', 'x'].includes(x.m) ? x.m : ''; return { s: m ? [] : SESSIONS.filter((s) => Array.isArray(x.s) && x.s.includes(s)), m }; }), by: who.name || who.email || '', at: Date.now() }; }
  const y = {}; for (const [k, v] of Object.entries(obj(body.y)).slice(0, 28)) { const m = /^([0-6])_(\d{1,2}:\d{2})$/.exec(k); if (!m || !SESSIONS.includes(m[2])) continue; if (!v) { y[k] = null; continue; }   /* back to filling by itself */ const seen = new Set(); const c = {}, g = {}; const segs = (Array.isArray(obj(v).s) ? v.s : []).slice(0, 20).map((s) => Object.assign({ g: S.clean(obj(s).g, 30), k: (Array.isArray(obj(s).k) ? s.k : []).filter((n) => names.includes(n)).slice(0, 8) }, [0, 1].includes(obj(s).o) ? { o: s.o } : {}));
    COURTS.forEach((n) => { const l = (Array.isArray(obj(obj(v).c)[n]) ? v.c[n] : []).map(String).filter((id) => { if (!ok(id) || seen.has(id)) return false; seen.add(id); return true; }).slice(0, PER_COURT); if (l.length) c[n] = l; const i = obj(obj(v).g)[n]; if (Number.isInteger(i) && segs[i]) g[n] = i; });
    y[k] = { c, g, s: segs, x: (Array.isArray(obj(v).x) ? v.x : []).map(String).filter(ok).slice(0, 60), by: who.name || who.email || '', at: Date.now() };
    if (Array.isArray(obj(v).n)) y[k].n = v.n.map(String).filter(ok).slice(0, 120); const note = String(obj(v).t || '').slice(0, 1500).trim(); if (note) y[k].t = note; if (obj(v).f && Array.isArray(v.w)) y[k].w = v.w.map(String).filter((id) => ok(id) && !seen.has(id)).slice(0, 120); if (obj(v).f) y[k].f = { at: Date.now(), by: who.name || who.email || '' }; }   /* n: did not come; t: what else the coach wrote in the note; f: the final list was saved (a test, nobody is told) */
  const bl = {}; for (const [k, v] of Object.entries(obj(body.b)).slice(0, 500)) { const m = /^([0-6])_(\d{1,2}:\d{2})\|(S|\d{1,2})$/.exec(k); if (!m || !SESSIONS.includes(m[2]) || !COURTS.includes(m[3])) continue; bl[k] = v ? { r: ['rent', 'fix', 'hold'].includes(obj(v).r) ? v.r : 'hold', n: S.clean(obj(v).n || '', 60), by: who.name || who.email || '' } : null; }   /* a court that is rented, in maintenance or blocked */
  const tx = {}; for (const [id, v] of Object.entries(obj(body.t)).slice(0, 400)) { if (ok(id)) tx[id] = v ? S.clean(v, 160) : null; }
  const grp = {}; for (const [n0, v] of Object.entries(obj(body.m)).slice(0, 30)) { const n = S.clean(n0, 30); if (!n || /^__/.test(n)) continue; grp[n] = v ? { n, h: SESSIONS.includes(v.h) ? v.h : '9:30', c: (Array.isArray(v.c) ? v.c : []).filter((c) => names.includes(c)).slice(0, 10), a: v.a === true, i: Number(v.i) || 0 } : null; }   // the groups, one by one
  const ren = (Array.isArray(body.rename) ? body.rename : []).slice(0, 5).map((r) => [S.clean(obj(r).from, 30), S.clean(obj(r).to, 30)]).filter((r) => r[0] && r[1]);
  const gref = db.doc('weekBoards/master'), wref = db.doc('weekBoards/m' + week); let out = '';
  await db.runTransaction(async (t) => {
    const gs = await t.get(gref), ws = await t.get(wref); const near = []; if (ren.length) for (let k = -1; k <= AHEAD; k++) { const id = 'm' + CAL.addDays(now, 7 * k); if (id !== 'm' + week) near.push(await t.get(db.doc('weekBoards/' + id))); }   /* a new name of a group reaches the other weeks too */ const G = gs.exists ? gs.data() || {} : {}, W = ws.exists ? ws.data() || {} : {}; let gr = Number(G.rev) || 0, wr = Number(W.rev) || 0;
    if (body.rev && String(body.rev) !== `${gr}.${wr}`) throw S.err(409, 'changed', 'Somebody else changed the week.');   // the page reads it again, puts both changes together and saves
    if (Object.keys(group).length || Object.keys(grp).length) { const pl = Object.assign({}, G.players || {}, group); Object.keys(pl).forEach((id) => { if (!pl[id]) delete pl[id]; }); gr++; if (G.players && G.wk && G.wk < now) { const nm = {}; Object.keys(G.players).forEach((id) => { if (known.get(id)) nm[id] = known.get(id); }); t.set(db.doc('weekBoards/g' + G.wk), { kind: 'g', week: G.wk, players: G.players, names: G.names || GROUPS, nm, at: Date.now() }); } const gl = new Map((Array.isArray(G.names) ? G.names : GROUPS).map((x, k) => [x.n, Object.assign({ i: k }, x)])); Object.entries(grp).forEach(([n, v]) => { if (v) gl.set(n, v); else gl.delete(n); }); const list = [...gl.values()].sort((a, b) => a.i - b.i).slice(0, 30).map((x) => ({ n: x.n, h: x.h, c: x.c || [], a: x.a === true })); t.set(gref, { players: pl, names: list, wk: now, rev: gr, at: Date.now(), byName: who.name || who.email || '' }); }
    const put = (was, add) => { const o = Object.assign({}, was || {}, add); Object.keys(o).forEach((k) => { if (!o[k]) delete o[k]; }); return o; };
    if ([p, y, bl, tx].some((o) => Object.keys(o).length)) { wr++; Object.keys(y).forEach((k) => { const was = ((W.y || {})[k] || {}).f; if (y[k] && y[k].f && was) y[k].f = was; }); const ny = Object.assign({}, W.y || {}, y); Object.keys(ny).forEach((k) => { if (!ny[k]) delete ny[k]; }); const np = Object.assign({}, W.p || {}, p); Object.keys(np).forEach((k) => { if (!np[k]) delete np[k]; }); const nm = {}; [...Object.keys(np), ...Object.values(ny).flatMap((v) => Object.values(v.c || {}).flat().concat(v.w || [], v.x || []))].forEach((id) => { const n = known.get(id) || (W.nm || {})[id]; if (n) nm[id] = n; }); t.set(wref, { week, p: np, y: ny, b: put(W.b, bl), t: put(W.t, tx), nm, rev: wr, at: Date.now(), by: who.email || '', byName: who.name || who.email || '' }); }
    near.forEach((d) => { if (!d.exists) return; const x = d.data() || {}; let hit = false; Object.values(x.y || {}).forEach((v) => (v.s || []).forEach((g) => { const r = ren.find((k) => k[0] === g.g); if (r) { g.g = r[1]; hit = true; } })); if (hit) { x.rev = (Number(x.rev) || 0) + 1; t.set(d.ref, x); } });
    out = `${gr}.${wr}`;
  });
  return { ok: true, rev: out };
}
module.exports = { get, save, rev, live, shortNames, slotOf, groupOf, mondayOf, SESSIONS };
