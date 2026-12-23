/* The coach's calendar (Antonio, Nov 19, 2026): "each coach has a calendar… it shows what academy hours they are doing and what
   their available spots are for privates… working hours 7 am to 7 pm… if I am a client and I click on the day, I book a private,
   I pick Nico, I see all his available slots."

   What a coach's day is made of:
   · academy hours — worked out from the players on their name: each player's training days and session time (the Play by Point
     time on the record, "04:00 PM-06:30 PM"), put together. No hand-typed timetable; it follows the roster.
   · privates — the ones booked on the backend (backend/state.privates) and the ones a family booked here (familyPrivates/<id>).
   · time off — what the coach (or a director) blocked: coachCal/<key>.off = [{ date, start, end }].
   · working hours — 7 to 19 every day unless coachCal/<key>.hours = { from, to } says otherwise.
   An open slot = inside the working hours, in the future, and touching none of the above. Half-hour starts.

   A family books a slot → familyPrivates/<id> { player, playerName, coach, key, kind, date, start, dur, email, court, status }.

   Nov 19, 2026 (late), Antonio: a tennis private takes the coach AND a court, together or not at all. The family is shown the
   courts free at that time and picks one (as Play by Point did); the engine holds it (lib/courts.js) in the same transaction as
   the lesson, so neither can be given twice. It is confirmed at once: "if it is in their schedule, they do not need to accept."
   The parent gets an e-mail, the coach a notification, and the coach has to mark it Received. That is only "I have seen it":
   the lesson stands either way. Not marked → the coach is reminded, then the coach's director is told (chase(), every 15 minutes).
   Fitness and mental privates take no court: the gym and the room are theirs; the coach just hears it.
   The rate and the charge stay with the academy; nothing is charged from here. */
'use strict';
const S = require('./stripe');
const CAL = require('./calendar');
const COURTS = require('./courts');

const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
const first = (s) => String(s || '').trim().split(/\s+/)[0] || '';
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const DOW3 = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const OPEN = 7, CLOSE = 19;                       // the working day, until a coach sets their own
const KINDS = { tennis: 'Tennis private', fitness: 'Fitness private', mental: 'Mental private' };
/* Who gives what besides tennis, until the team list carries it (settings/coachCal { fitness:[names], mental:[names], hide:[names] } overrides). */
const DEFAULTS = { fitness: ['Tara'], mental: ['Toño'], hide: ['Sebastien', 'Paolo'] };
/* The names on the players are first names or nicknames; the backend's privates carry full names. */
const ALIAS = { et: ['etienne', 'pierreetienne', 'pierre'], mauri: ['mauricio'], tono: ['tonio', 'antoniofernandez'], kamryn: ['kam'], quinnton: ['quinton'] };
const sameCoach = (key, name) => { const f = fold(first(name)); const k = fold(key); if (!f || !k) return false; return f === k || (ALIAS[k] || []).includes(f) || Object.keys(ALIAS).some((a) => a === f && (ALIAS[a] || []).includes(k)); };

function fmtT(h) { const H = Math.floor(h), M = Math.round((h - H) * 60); const hh = ((H + 11) % 12) + 1; return hh + ':' + String(M).padStart(2, '0') + ' ' + (H >= 12 ? 'PM' : 'AM'); }
/* "04:00 PM-06:30 PM, 07:45 AM-09:45 AM" → [[16, 18.5], [7.75, 9.75]] */
function ranges(text) {
  const out = []; const re = /(\d{1,2}):(\d{2})\s*([AP]M)\s*-\s*(\d{1,2}):(\d{2})\s*([AP]M)/gi; let m;
  const h = (hh, mm, ap) => { let x = Number(hh) % 12; if (/pm/i.test(ap)) x += 12; return x + Number(mm) / 60; };
  while ((m = re.exec(String(text || '')))) { const a = h(m[1], m[2], m[3]), b = h(m[4], m[5], m[6]); if (b > a) out.push([a, b]); }
  return out;
}
/* Which hours on which day (Nov 21, 2026 — "10 and under on Saturday 4:30 to 6:30? That is only during the week; Saturday is 9 to
   10:30"). Play by Point's line lists every time of a program in one string, "04:30 PM-06:30 PM, 09:00 AM-10:30 AM", without the day.
   For 10 & Under, when the line has a morning and an afternoon time, the weekend takes the morning and the weekdays the
   afternoon. Every other line is read as before: all its hours on every training day. */
const U10 = /10\s*(&|and)?\s*u|under\s*10|u\s*10|red ball|orange ball|green ball/i;
const WEEKEND = ['sat', 'sun'];
function rangesOn(en, w) {
  en = en || {}; const all = ranges((en.pbp && en.pbp.time) || en.time || ''); if (all.length < 2) return all;
  if (!U10.test(String(en.programName || en.programShort || en.program || ''))) return all;
  const am = all.filter((r) => r[0] < 12), pm = all.filter((r) => r[0] >= 12);
  if (!am.length || !pm.length) return all;
  return WEEKEND.includes(w) ? am : pm;
}
/* the same, in words, per training day: { mon: '4:30–6:30 PM', sat: '9:00–10:30 AM' } — what the client account shows */
function timesByDay(en) {
  const out = {}; const days = (Array.isArray((en || {}).days) ? en.days : []).map((d) => String(d).slice(0, 3).toLowerCase()).filter((d) => DOW3.includes(d));
  const word = (r) => { const a = fmtT(r[0]), b = fmtT(r[1]); return a.slice(-2) === b.slice(-2) ? a.slice(0, -3) + '–' + b : a + '–' + b; };
  days.forEach((d) => { const t = rangesOn(en, d).map(word).join(', '); if (t) out[d] = t; });
  return out;
}
const merge = (list) => { const s = list.slice().sort((a, b) => a[0] - b[0]); const out = []; for (const r of s) { const l = out[out.length - 1]; if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else out.push([r[0], r[1]]); } return out; };

/* The roster, read once every few minutes per engine instance: 1,200 records are not read for every tap on a day. */
let ROSTER = null; let CLOCK = () => Date.now();
async function roster(db) {
  if (ROSTER && CLOCK() - ROSTER.at < 5 * 60 * 1000) return ROSTER.list;
  const snap = await db.collection('players').get();
  const list = snap.docs.map((d) => Object.assign({ id: d.id }, d.data() || {})).filter((p) => (!p.status || p.status === 'active') && p.startHeld !== true);   // a new family is on no roster until the payment and the signed waiver are in (lib/onboarding.js)
  ROSTER = { at: CLOCK(), list }; return list;
}
async function config(db) { try { const s = await db.doc('settings/coachCal').get(); return Object.assign({}, DEFAULTS, s.exists ? (s.data() || {}) : {}); } catch (e) { return DEFAULTS; } }

/* The academy hours of one coach: { mon: [[16, 18.5]], … } from the players on their name. A player with no days on file counts Monday to Friday. */
function academyHours(players, key) {
  const by = {}; DOW3.forEach((d) => { by[d] = []; });
  for (const p of players) {
    if (![p.coach, p.coach2, p.coach3].some((c) => c && sameCoach(key, c))) continue;
    const en = p.enroll || {}; const rs = ranges((en.pbp && en.pbp.time) || en.time || ''); if (!rs.length) continue;
    let days = (Array.isArray(en.days) ? en.days : []).map((d) => String(d).slice(0, 3).toLowerCase()).filter((d) => DOW3.includes(d));
    if (!days.length) days = ['mon', 'tue', 'wed', 'thu', 'fri'];
    days.forEach((d) => rangesOn(en, d).forEach((r) => by[d].push(r)));
  }
  DOW3.forEach((d) => { by[d] = merge(by[d]); });
  return by;
}
/* How a coach's name reads to a family (Nov 22, 2026: "remove the Coach in front, just first name and the initial of the last name"):
   the name the academy uses, plus the first letter of the last name on the staff list when there is one. Remembered five minutes. */
let LABELS = null;
async function labels(db) {
  if (LABELS && CLOCK() - LABELS.at < 5 * 60 * 1000) return LABELS.list;
  let list = []; try { list = (await db.collection('staff').get()).docs.map((d) => String((d.data() || {}).name || '').trim()).filter((n) => /\s/.test(n)); } catch (e) { list = []; }
  LABELS = { at: CLOCK(), list }; return list;
}
function labelOf(list, key, name) {
  const hits = (list || []).filter((full) => sameCoach(key, full)); if (hits.length !== 1) return name;          // nobody, or two people with that first name: the name alone
  const last = hits[0].trim().split(/\s+/).pop(); return /^[A-Za-zÀ-ÿ]/.test(last) ? name + ' ' + last[0].toUpperCase() + '.' : name;
}
/* Every coach a family can book, by kind. Tennis: the names on the active players, less the fitness and mental names and anyone hidden. */
async function coaches(db, kind) {
  const cfg = await config(db); const hide = (cfg.hide || []).map(fold); const full = await labels(db);
  if (kind === 'fitness' || kind === 'mental') return (cfg[kind] || []).map((n) => ({ key: fold(n), name: n, label: labelOf(full, fold(n), n) }));
  const players = await roster(db); const seen = new Map(); const not = (cfg.fitness || []).map(fold);
  for (const p of players) for (const c of [p.coach, p.coach2, p.coach3]) { const n = first(c); const k = fold(n); if (!k || hide.includes(k) || not.includes(k)) continue; if (!seen.has(k)) seen.set(k, { key: k, name: n, n: 0 }); seen.get(k).n++; }
  return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({ key: c.key, name: c.name, label: labelOf(full, c.key, c.name) }));
}
async function calDoc(db, key) { try { const s = await db.doc('coachCal/' + key).get(); return s.exists ? (s.data() || {}) : {}; } catch (e) { return {}; } }
/* The privates on a coach's name between two dates, from both places; the same lesson is counted once. */
async function privatesOf(db, key, from, to) {
  const out = [];
  try { const st = await db.doc('backend/state').get(); const list = st.exists ? ((st.data() || {}).privates || []) : [];
    (Array.isArray(list) ? list : []).forEach((x) => { if (x && isDate(x.date) && x.date >= from && x.date <= to && sameCoach(key, x.coach)) out.push({ id: x.id || '', date: x.date, start: Number(x.start), dur: Number(x.dur) || 1, pid: x.pid || '', src: 'desk' }); }); } catch (e) { /* the page's record is unreadable: the family ones still count */ }
  try { const snap = await db.collection('familyPrivates').where('key', '==', key).get();
    snap.docs.forEach((d) => { const x = d.data() || {}; if (x.status === 'canceled' || !isDate(x.date) || x.date < from || x.date > to) return; const start = Number(x.start), dur = (Number(x.dur) || 60) / 60;
      if (out.some((o) => o.date === x.date && o.start === start)) return;   // already put on a court by the front desk
      out.push({ id: d.id, date: x.date, start, dur, pid: x.player || '', playerName: x.playerName || '', kind: x.kind || 'tennis', src: 'family', status: x.status || 'booked', court: x.court || '', courtName: x.court ? COURTS.nameOf(x.court) : '', ack: !!x.ackAt, done: x.status === 'done', origin: x.origin || '' }); }); } catch (e) { /* none yet */ }
  return out.sort((a, b) => (a.date + String(a.start).padStart(5, '0')).localeCompare(b.date + String(b.start).padStart(5, '0')));
}
function nowET(now) { const d = now ? new Date(now) : new Date(CLOCK()); const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }); const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value])); return { date: CAL.todayET(d), h: Number(p.hour) + Number(p.minute) / 60 }; }

/* WHAT KIND OF DAY IT IS (F-122, Dec 21, 2026: the coach's calendar showed normal academy sessions and open private times on Dec 24,
   25, 26, 31 and Jan 1). Three facts, all from the rules file, none typed here:
     · academy sessions run only on a training day: a weekday in term and outside a break (a Saturday the same, in term);
     · a day in `academy_closed` is shut: no sessions and no private lessons;
     · a day in `half_days` is a morning: private lessons stop at its `until` hour. */
function dayKind(date) {
  const R = CAL.RULES || {}; const w = CAL.dow(date);
  const closed = ((R.academy_closed && R.academy_closed.dates) || []).includes(date) || (R.closed_days || []).includes(date);
  const half = ((R.half_days && R.half_days.days) || []).find((h) => h && h.date === date) || null;
  const brk = (R.breaks || []).find((b) => date >= b.from && date <= b.to) || null;
  const sessions = !closed && w !== 0 && (w === 6 ? CAL.inTerm(date) && !brk : CAL.isTrainingDay(date));
  const note = closed ? 'The academy is closed' : half ? `Half day: until ${fmtT(Number(half.until))}` + (brk ? ` · ${brk.label}, no academy sessions` : '') : brk && w !== 0 ? `${brk.label}: no academy sessions` : '';
  return { closed, until: half ? Number(half.until) : null, sessions, note };
}
/* One day of one coach: the pieces and the open starts for a lesson of `durMin`. Pure once the data is in hand (tested). */
function dayOf({ date, academy, privates, cal, durMin, now }) {
  const kind = dayKind(date);
  const w = DOW3[CAL.dow(date)]; const hours = cal && cal.hours ? cal.hours : {}; const from = Number.isFinite(Number(hours.from)) ? Number(hours.from) : OPEN, to = Number.isFinite(Number(hours.to)) ? Number(hours.to) : CLOSE;
  const busy = [];
  if (kind.sessions) (academy[w] || []).forEach((r) => busy.push({ a: r[0], b: r[1], what: 'academy' }));
  (privates || []).filter((x) => x.date === date).forEach((x) => busy.push({ a: x.start, b: x.start + x.dur, what: 'private', id: x.id, src: x.src, pid: x.pid, playerName: x.playerName || '', kind: x.kind || '', courtName: x.courtName || '', ack: x.src === 'family' ? !!x.ack : true, done: x.done === true, origin: x.origin || '' }));
  ((cal && cal.off) || []).filter((o) => o && o.date === date).forEach((o) => busy.push({ a: Number(o.start), b: Number(o.end), what: 'off' }));
  const dur = (Number(durMin) || 60) / 60; const slots = [];
  const last = kind.until != null ? Math.min(to, kind.until) : to;
  for (let h = from; h + dur <= last + 1e-9; h += 0.5) {
    if (kind.closed) break;                                                                    // the academy is shut that day
    if ((Array.isArray(hours.closed) ? hours.closed : []).includes(w)) break;               // a weekday the coach takes no privates
    if (now && (new Date(date + 'T00:00:00Z').getTime() - new Date(now.date + 'T00:00:00Z').getTime()) / 36e5 + h - now.h <= (now.lead == null ? 1 : now.lead)) continue;   // not in the past, and not inside the notice: an hour for the team, FAMILY_NOTICE for a family
    if (busy.some((x) => h < x.b - 1e-9 && h + dur > x.a + 1e-9)) continue;
    slots.push({ start: h, label: fmtT(h) });
  }
  return { date, from, to, busy: busy.sort((x, y) => x.a - y.a), slots, note: kind.note, closed: kind.closed, until: kind.until };
}
async function slotsFor(db, key, date, durMin, lead) {
  const [players, cal, pv] = await Promise.all([roster(db), calDoc(db, key), privatesOf(db, key, date, date)]);
  return dayOf({ date, academy: academyHours(players, key), privates: pv, cal, durMin, now: Object.assign(nowET(), lead == null ? {} : { lead }) });
}
/* A family books a private at least 24 hours ahead (Nov 21, 2026 — "I want people to book at least 24 hours in advance… if that day
   is not available, it gives you options for the next days"). When the day asked for has no open time with that coach, the answer
   also carries the next days that do: up to four of them, inside the next three weeks. */
const FAMILY_NOTICE = 24, NEXT_DAYS = 4, NEXT_SPAN = 21;
async function nextOpen(db, key, date, durMin) {
  const to = CAL.addDays(date, NEXT_SPAN); const [players, cal, pv] = await Promise.all([roster(db), calDoc(db, key), privatesOf(db, key, date, to)]);
  const academy = academyHours(players, key); const now = Object.assign(nowET(), { lead: FAMILY_NOTICE }); const out = [];
  for (let i = 1; i <= NEXT_SPAN && out.length < NEXT_DAYS; i++) { const d = CAL.addDays(date, i); if (dayKind(d).closed) continue;   /* F-160: a closed day (Dec 25, Jan 1) is never suggested */
    const day = dayOf({ date: d, academy, privates: pv, cal, durMin, now }); if (day.slots.length) out.push({ date: d, open: day.slots.length, first: day.slots[0].label }); }
  return out;
}

/* A booking reference a parent can quote (F-51, Dec 15, 2026): short, the same every time for the same booking, no lookalike letters. */
function refOf(id, pre) { const A = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; let h = 2166136261; for (const ch of String(id || '')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } let out = ''; for (let i = 0; i < 6; i++) { out += A[h % A.length]; h = Math.floor(h / A.length) + (i === 2 ? 7919 * (String(id || '').length + 1) : 0); } return (pre || 'PV') + '-' + out; }
const BILLED = 'Billed by the academy to the card on file after the lesson.';
/* the price a parent is shown for a private (owner, Dec 16, 2026: $150 an hour); one number in billing-rules.json under "privates" */
let HOUR_USD = Number(((CAL.RULES || {}).privates || {}).hour_usd) || 0;
/* by coach (owner, Dec 16, 2026: "get all the prices for each coach individually from Play by Point"); a coach not on the list shows the default */
/* The app shows a coach the short way ("Mauri P.", "ET D.", "Eric"), Play by Point the long way ("Mauricio Paiva"). A coach matches
   on the first name, and on the last name or its initial when the app gives one (Dec 16, 2026: the first version matched full names only and every coach showed the default). */
const nameParts = (s) => { const w = String(s || '').trim().split(/\s+/).filter(Boolean); return { first: fold(w[0]), last: w.length > 1 ? fold(w[w.length - 1]) : '' }; };
const BY_COACH = (((CAL.RULES || {}).privates || {}).by_coach || []).map((x) => ({ names: (x.names || []).map(nameParts), usd: Number(x.hour_usd) || 0, test: x.test === true }));
function hourOf(coach) { const c = nameParts(coach); if (!c.first) return HOUR_USD;
  /* a test entry (the App Testing coach, Dec 18, 2026) matches on the full name only, so it can never give its price to a real coach */
  const hit = BY_COACH.find((x) => x.names.some((n) => x.test ? (n.first === c.first && n.last === c.last) : (n.first === c.first && (!c.last || !n.last || (c.last.length === 1 ? n.last[0] === c.last : n.last === c.last)))));   // an entry with a first name only ("Ginella") matches that first name whatever last name the app shows
  return hit && hit.usd ? hit.usd : HOUR_USD; }
/* Programs & prices (owner, Dec 22, 2026): an owner changes a coach's hourly rate, or the default one. A private is charged by amount
   (this rate times the length), not by a Stripe price, so the rate here is all there is to change. rateList(): one line per coach
   entry of the rules file plus the default; setRates({ key: usd }) lays the owners' changes over the rules file (missing = the file's own). */
const BASE_HOUR = HOUR_USD; BY_COACH.forEach((x) => { x.base = x.usd; x.key = (x.names[0] ? x.names[0].first + (x.names[0].last ? '-' + x.names[0].last : '') : ''); });
const RATE_NAMES = (((CAL.RULES || {}).privates || {}).by_coach || []).map((x) => String((x.names || [])[0] || ''));
function rateList() { return [{ key: 'default', name: 'Any coach not listed', usd: HOUR_USD, base: BASE_HOUR }].concat(BY_COACH.map((x, i) => ({ key: x.key, name: RATE_NAMES[i], usd: x.usd, base: x.base, test: x.test }))); }
function setRates(map) { const m = map || {}; HOUR_USD = Number(m.default) > 0 ? Number(m.default) : BASE_HOUR; BY_COACH.forEach((x) => { x.usd = Number(m[x.key]) > 0 ? Number(m[x.key]) : x.base; }); }
function centsOf(dur, coach) { const H = hourOf(coach); return H ? Math.round(H * 100 * (Number(dur) || 60) / 60) : 0; }
function priceOf(dur, coach) { const H = hourOf(coach); if (!H) return ''; const v = H * (Number(dur) || 60) / 60; return '$' + (Number.isInteger(v) ? v : v.toFixed(2)); }

/* ── the family's side ── */
const AHEAD_DAYS = 370;
async function familySlots(db, who, body, players) {
  const kind = KINDS[body.kind] ? body.kind : 'tennis'; const date = String(body.date || ''); const p = (players || []).find((x) => x.id === S.clean(body.player, 60));
  if (!p) throw S.err(404, 'player', 'Which player?');
  const today = CAL.todayET(); if (!isDate(date) || date < today || date > CAL.addDays(today, AHEAD_DAYS)) throw S.err(400, 'date', 'Pick a day from today on.');
  const list = await coaches(db, kind); const mine = [p.coach, p.coach2, p.coach3].map((c) => fold(first(c))).filter(Boolean);
  const cs = list.map((c) => Object.assign({ mine: mine.includes(c.key), price: priceOf(60, c.label || c.name) }, c)).sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name));
  const key = fold(body.coach); const dur = [30, 60, 90].includes(Number(body.dur)) ? Number(body.dur) : 60;
  if (!key) return { kind, kindLabel: KINDS[kind], date, coaches: cs, coach: '', slots: [] };
  const c = cs.find((x) => x.key === key); if (!c) throw S.err(404, 'coach', 'That coach does not give this lesson.');
  const day = await slotsFor(db, key, date, dur, FAMILY_NOTICE);
  return { kind, kindLabel: KINDS[kind], date, coaches: cs, coach: key, coachName: c.name, price: priceOf(dur, c.label || c.name), dur, slots: day.slots, notice: FAMILY_NOTICE, next: day.slots.length ? [] : await nextOpen(db, key, date, dur) };
}
/* The courts free at that time, for the family to pick from. Fitness and mental take none. */
async function familyCourts(db, who, body, players) {
  const kind = KINDS[body.kind] ? body.kind : 'tennis'; const date = String(body.date || ''); const start = Number(body.start); const dur = [30, 60, 90].includes(Number(body.dur)) ? Number(body.dur) : 60;
  if (!(players || []).some((x) => x.id === S.clean(body.player, 60))) throw S.err(404, 'player', 'Which player?');
  if (kind !== 'tennis') return { needs: false, courts: [] };
  if (!isDate(date) || !Number.isFinite(start)) throw S.err(400, 'slot', 'Pick a time.');
  return { needs: true, courts: await COURTS.free(db, date, start, dur, 'tennis') };
}
const whenText = (date, start) => `${new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })} at ${fmtT(start)}`;
async function familyBook(db, who, body, players, deps) {
  const kind = KINDS[body.kind] ? body.kind : 'tennis'; const date = String(body.date || ''); const start = Number(body.start); const dur = [30, 60, 90].includes(Number(body.dur)) ? Number(body.dur) : 60;
  const p = (players || []).find((x) => x.id === S.clean(body.player, 60)); if (!p) throw S.err(404, 'player', 'Which player?');
  const key = fold(body.coach); const list = await coaches(db, kind); const c = list.find((x) => x.key === key); if (!c) throw S.err(404, 'coach', 'Pick a coach.');
  if (!isDate(date) || !Number.isFinite(start)) throw S.err(400, 'slot', 'Pick a time.');
  const id = `${key}_${date}_${String(Math.round(start * 100)).padStart(4, '0')}`; const ref = db.doc('familyPrivates/' + id);
  const day = await slotsFor(db, key, date, dur, FAMILY_NOTICE);
  { const n = nowET(); const away = (new Date(date + 'T00:00:00Z').getTime() - new Date(n.date + 'T00:00:00Z').getTime()) / 36e5 + start - n.h; if (away <= FAMILY_NOTICE) throw S.err(409, 'notice', 'A private is booked at least 24 hours ahead. Pick a later time.'); }
  if (!day.slots.some((s) => Math.abs(s.start - start) < 1e-9)) throw S.err(409, 'taken', 'That time was just taken. Pick another one.');
  const needsCourt = kind === 'tennis'; const court = needsCourt ? S.clean(body.court, 4) : '';
  if (needsCourt && !COURTS.byId(court)) throw S.err(400, 'court', 'Pick a court.');
  const rec = { player: p.id, playerName: p.name || '', coach: c.name, key, kind, date, start, dur, email: who.email, by: who.name || who.email, status: 'confirmed', court, at: CLOCK(), ackAt: 0, nudges: 0, ref: refOf(id), cents: centsOf(dur, c.label || c.name) };
  // one transaction: the lesson's id is the coach's slot, the holds' ids are the court's half hours. Either all of it is written or none.
  let held = null;
  await db.runTransaction(async (t) => {
    const was = await t.get(ref); if (was.exists && (was.data() || {}).status !== 'canceled') throw S.err(409, 'taken', 'That time was just taken. Pick another one.');
    held = needsCourt ? await COURTS.holdIn(t, db, { date, court, start, durMin: dur, ref: id, what: 'private', label: first(c.name) + ' · ' + (p.name || ''), coach: c.name, player: p.name || '', by: who.email }) : null;
    t.set(ref, rec);
  });
  const when = whenText(date, start); const where = held ? held.courtName : '';
  const line = `${KINDS[kind]} booked by the family: ${p.name} with ${c.name}, ${when} (${dur} min)${where ? ', ' + where : ''}. Reference ${refOf(id)}.`;
  // Dec 17: the three notices go out side by side (they went one after the other and the parent watched "Booking…" for about 10 seconds)
  await Promise.all([
    (async () => { try { if (deps && deps.tellCoach) await deps.tellCoach(c.name, `New private: ${p.name}, ${when} (${dur} min)${where ? ', ' + where : ''}. Booked by the family in the app and confirmed. Open your Calendar and tap Received so we know you have seen it.`); } catch (e) { /* a notice is a nicety */ } })(),
    (async () => { try { if (deps && deps.tellDesk) await deps.tellDesk(line); } catch (e) { /* a notice is a nicety */ } })(),
    (async () => { try { if (deps && deps.tellFamily) await deps.tellFamily(who.email, { subject: `Private lesson confirmed: ${p.name}, ${when}`, text: [`Hello${who.name ? ' ' + first(who.name) : ''},`, '', `${p.name}'s ${KINDS[kind].toLowerCase()} is confirmed.`, '', `Coach: ${c.name}`, `When: ${when} (${dur} minutes)`].concat(where ? [`Where: ${where}`] : []).concat(priceOf(dur, c.label || c.name) ? [`Price: ${priceOf(dur, c.label || c.name)}`] : []).concat([`Reference: ${refOf(id)}`, '', BILLED, '', 'Free to cancel in the app until 24 hours before. After that, or for a no-show, the lesson is charged.', '', 'ProWorld Academy']).join('\n'), push: { title: 'Private confirmed', body: `${p.name} with ${first(c.name)}, ${when}${where ? ', ' + where : ''}.`, url: '/family', tag: 'private-' + id } }); } catch (e) { /* a notice is a nicety */ } })(),
  ]);
  return { ok: true, id, ref: refOf(id), price: priceOf(dur, c.label || c.name), coach: c.name, date, start, dur, time: fmtT(start), kindLabel: KINDS[kind], court, courtName: where };
}
/* What a private costs and when (brief c-5, Dec 17, 2026; R-011, Questions #22): nothing at booking; "charged in the app the same day,
   when the coach marks lesson done"; "cancel 24 hours or more ahead is free; later, or a no-show, is charged".
   settle() is the one place a private is billed. deps.charge(email, cents, label, id) charges the family's card on file and answers
   { ok, intent, card }, or { skip: true } for a family that is not billed in the app yet (the Admin switch, off by default): then
   nothing is charged, the lesson is filed as owed and Admin is told to bill it where the family is billed today. Never twice. */
const usd = (c) => '$' + (c % 100 ? (c / 100).toFixed(2) : String(c / 100));
async function settle(db, id, why, deps) {
  const ref = db.doc('familyPrivates/' + id); const snap = await ref.get(); const x = snap.exists ? (snap.data() || {}) : null; if (!x) return null;
  if (x.bill && (x.bill.state === 'paid' || x.bill.state === 'owed')) return x.bill;
  const cents = Number(x.cents) || centsOf(x.dur, x.coach); const when = whenText(x.date, Number(x.start));
  const word = why === 'late-cancel' ? 'canceled inside 24 hours' : why === 'no-show' ? 'no-show' : 'lesson done';
  const label = `${KINDS[x.kind] || 'Private'} · ${x.playerName} with ${x.coach} · ${when}${why === 'done' ? '' : ' · ' + word}`;
  let bill = { state: 'owed', cents, why, at: CLOCK() };
  if (cents > 0 && deps && deps.charge && x.email) {
    /* F-162: the QuickBooks fields of a private; coach_id is the coach's key in the app */
    const qb = require('./qb').forLesson({ cls: x.kind === 'fitness' ? 'Fitness' : x.kind === 'soccer' ? 'Soccer' : 'Private lessons', item: `${KINDS[x.kind] || 'Private'} · ${Number(x.dur) || 60} min`, when: x.date, child: x.playerName, coach: x.key || fold(x.coach) });
    let r = null; try { r = await deps.charge(x.email, cents, label, id, qb); } catch (e) { r = { ok: false }; }
    if (r && r.ok) bill = { state: 'paid', cents, why, at: CLOCK(), intent: r.intent || '', card: r.card || '' };
    else if (r && r.skip) bill.note = 'not billed in the app';
    else bill.note = 'card not charged';
  }
  await ref.set({ bill }, { merge: true });
  if (bill.state === 'paid') { try { if (deps && deps.tellFamily) await deps.tellFamily(x.email, { subject: `Private lesson charged: ${usd(cents)}`, text: ['Hello,', '', `${x.playerName}'s private with ${x.coach}, ${when}: ${word}.`, `${usd(cents)} was charged to ${bill.card || 'the card on file'}. The receipt is in Billing, in your account.`, `Reference: ${x.ref || refOf(id)}`, '', 'ProWorld Academy'].join('\n'), push: { title: 'Private charged', body: `${usd(cents)} · ${x.playerName} with ${first(x.coach)}, ${when}.`, url: '/family#billing', tag: 'private-bill-' + id } }); } catch (e) { /* the receipt still goes */ } }
  else { try { if (deps && deps.tellDesk) await deps.tellDesk(`Private to bill by hand (${bill.note || 'no card'}): ${x.playerName} with ${x.coach}, ${when}, ${usd(cents)}, ${word}. Reference ${x.ref || refOf(id)}.`); } catch (e) { /* nicety */ } }
  return bill;
}
async function familyCancel(db, who, body, players, deps) {
  const id = S.clean(body.id, 80); const ref = db.doc('familyPrivates/' + id); const snap = await ref.get(); const x = snap.exists ? (snap.data() || {}) : null;
  if (!x || x.status === 'canceled' || !(players || []).some((p) => p.id === x.player)) throw S.err(404, 'private', 'That private is not on this account.');
  const now = nowET(); const hoursAway = (new Date(x.date + 'T00:00:00Z').getTime() - new Date(now.date + 'T00:00:00Z').getTime()) / 36e5 + x.start - now.h;
  const late = hoursAway < 24; const cents = Number(x.cents) || centsOf(x.dur, x.coach); const price = cents ? usd(cents) : '';
  if (hoursAway < 0) throw S.err(400, 'past', 'That private has already started. Write to Admin in Messages.');
  /* the outcome first (brief c-5 step 8): the screen asks, the parent reads free or charged, then confirms */
  if (body.preview === true) return { ok: true, preview: true, late, price, said: late ? `This private is in less than 24 hours. You'll be charged ${price || 'the lesson'}.` : 'Free to cancel. Nothing is charged.' };
  if (late && body.late !== true) throw S.err(409, 'late_confirm', `This private is in less than 24 hours. You'll be charged ${price || 'the lesson'}. Tap again to cancel it.`);
  await ref.set(Object.assign({ status: 'canceled', canceledAt: CLOCK(), canceledBy: who.email }, late ? { late: true } : {}), { merge: true });
  try { await COURTS.release(db, id); } catch (e) { /* the court comes back with the next sweep of this lesson */ }
  const when = `${x.date} at ${fmtT(x.start)}`;
  let bill = null; if (late) { try { bill = await settle(db, id, 'late-cancel', deps); } catch (e) { bill = null; } }
  try { if (deps && deps.tellCoach) await deps.tellCoach(x.coach, `Private canceled by the family: ${x.playerName}, ${when}.${late ? ' Inside 24 hours: the lesson is charged.' : ''}`); } catch (e) { /* nicety */ }
  try { if (deps && deps.tellDesk) await deps.tellDesk(`Private canceled by the family: ${x.playerName} with ${x.coach}, ${when}.${late ? ' Inside 24 hours: charged.' : ''} Reference ${x.ref || refOf(id)}.`); } catch (e) { /* nicety */ }
  if (!late) { try { if (deps && deps.tellFamily) await deps.tellFamily(who.email, { subject: `Private lesson canceled: ${x.playerName}, ${whenText(x.date, Number(x.start))}`, text: ['Hello,', '', `${x.playerName}'s private with ${x.coach}, ${whenText(x.date, Number(x.start))}, is canceled. Nothing is charged.`, `Reference: ${x.ref || refOf(id)}`, '', 'ProWorld Academy'].join('\n'), push: { title: 'Private canceled', body: `${x.playerName} with ${first(x.coach)}, ${whenText(x.date, Number(x.start))}. Nothing is charged.`, url: '/family', tag: 'private-x-' + id } }); } catch (e) { /* nicety */ } }
  return { ok: true, late, charged: !!(bill && bill.state === 'paid'), price: late ? price : '' };
}
/* "Lesson done" (R-011): the coach of the lesson, a director or Admin marks it the day of the lesson or after; the card on file is
   charged then. A no-show is charged the same way. Marked twice, it is charged once. */
async function done(db, who, body, deps) {
  const id = S.clean(body.id, 80); const ref = db.doc('familyPrivates/' + id); const s = await ref.get(); const x = s.exists ? (s.data() || {}) : null;
  if (!x || x.status === 'canceled') throw S.err(404, 'private', 'That private is not on the calendar any more.');
  if (!who.admin) { const own = (who.keys || []).map(fold).some((k) => k === x.key || sameCoach(x.key, k)); if (!own && !who.director) throw S.err(403, 'private', 'That private is on another coach.'); }
  if (x.date > nowET().date) throw S.err(400, 'early', 'A lesson is marked done the day it is given.');
  const why = body.noShow === true ? 'no-show' : 'done';
  await ref.set({ status: 'done', doneAt: x.doneAt || CLOCK(), doneBy: x.doneBy || who.email, noShow: why === 'no-show' }, { merge: true });
  const bill = await settle(db, id, why, deps);
  return { ok: true, id, status: 'done', bill: bill ? { state: bill.state, cents: bill.cents } : null };
}
/* What a family sees of its own bookings: from today on. */
async function familyList(db, playerIds, today) {
  const out = []; const ids = Array.from(new Set(playerIds || [])).slice(0, 10); if (!ids.length) return out;
  try { const snap = await db.collection('familyPrivates').where('player', 'in', ids).get();
    snap.docs.forEach((d) => { const x = d.data() || {}; if (x.status === 'canceled' || !isDate(x.date) || x.date < today) return; out.push({ id: d.id, ref: x.ref || refOf(d.id), pid: x.player, date: x.date, start: Number(x.start), time: fmtT(Number(x.start)), coach: first(x.coach), kind: x.kind || 'tennis', dur: x.dur || 60, own: true, court: x.court ? COURTS.nameOf(x.court) : '' }); }); } catch (e) { /* none */ }
  return out;
}

/* ── the coach's side: a week of their calendar, and time off ── */
async function week(db, who, body) {
  const all = await coaches(db, 'tennis'); const cfg = await config(db); (cfg.fitness || []).concat(cfg.mental || []).forEach((n) => { const k = fold(n); if (!all.some((c) => c.key === k)) all.push({ key: k, name: n }); });
  const own = (who.keys || []).map(fold).find((k) => all.some((c) => c.key === k || sameCoach(c.key, k))) || fold((who.keys || [])[0] || '');
  const ownKey = (all.find((c) => c.key === own || sameCoach(c.key, own)) || {}).key || own;
  const key = who.director ? (fold(body.coach) || ownKey || (all[0] && all[0].key) || '') : ownKey;
  if (!key) throw S.err(404, 'coach', 'No players are on your name yet, so there is no calendar to show.');
  const today = CAL.todayET(); let from = isDate(body.from) ? body.from : today; from = CAL.addDays(from, -((CAL.dow(from) + 6) % 7));   // the Monday of that week
  const to = CAL.addDays(from, 6);
  const [players, cal, pv] = await Promise.all([roster(db), calDoc(db, key), privatesOf(db, key, from, to)]);
  const academy = academyHours(players, key); const names = new Map(players.map((p) => [p.id, p.name]));
  const days = []; let hAcademy = 0, hPrivate = 0;
  for (let i = 0; i < 7; i++) { const date = CAL.addDays(from, i); const d = dayOf({ date, academy, privates: pv, cal, durMin: 60, now: nowET() });
    d.busy.forEach((b) => { if (b.what === 'academy') hAcademy += b.b - b.a; if (b.what === 'private') hPrivate += b.b - b.a; });
    days.push({ date, note: d.note || '', closed: d.closed === true, hours: [d.from, d.to], items: d.busy.map((b) => ({ what: b.what, a: b.a, b: b.b, time: fmtT(b.a) + ' – ' + fmtT(b.b), who: b.what === 'private' ? (b.playerName || names.get(b.pid) || '') : '', src: b.src || '', kind: b.kind || '', id: b.what === 'private' && b.src === 'family' ? b.id : '', court: b.courtName || '', ack: b.what === 'private' ? b.ack !== false : true, done: b.done === true, origin: b.origin || '' })), open: d.slots.length, openTimes: d.slots.map((s) => s.label) }); }
  const name = (all.find((c) => c.key === key) || {}).name || key;
  return { coach: key, coachName: name, coaches: who.director ? all : [], from, to, today, days, totals: { academy: Math.round(hAcademy * 100) / 100, privates: Math.round(hPrivate * 100) / 100 }, canEdit: who.director || key === ownKey };
}
async function setOff(db, who, body) {
  const all = await coaches(db, 'tennis'); const ownKey = (all.find((c) => (who.keys || []).map(fold).some((k) => c.key === k || sameCoach(c.key, k))) || {}).key || fold((who.keys || [])[0] || '');
  const key = who.director && body.coach ? fold(body.coach) : ownKey; if (!key) throw S.err(404, 'coach', 'Which coach?');
  const date = String(body.date || ''); const start = Number(body.start), end = Number(body.end);
  if (!isDate(date) || date < CAL.todayET()) throw S.err(400, 'date', 'Pick a day from today on.');
  const ref = db.doc('coachCal/' + key); const cal = await calDoc(db, key); let off = (Array.isArray(cal.off) ? cal.off : []).filter((o) => o && isDate(o.date) && o.date >= CAL.addDays(CAL.todayET(), -7));
  if (body.remove) off = off.filter((o) => !(o.date === date && Number(o.start) === start));
  else { if (!(end > start) || start < 0 || end > 24) throw S.err(400, 'time', 'The end is before the start.'); off.push({ date, start, end, by: who.email, at: CLOCK() }); }
  await ref.set({ off, updatedAt: CLOCK(), updatedBy: who.email }, { merge: true });
  return { ok: true, off: off.length };
}
/* "Received": the coach has seen the private. It changes nothing about the lesson; it stops the reminders. A director can mark it for a coach. */
async function ack(db, who, body) {
  const id = S.clean(body.id, 80); const ref = db.doc('familyPrivates/' + id); const s = await ref.get(); const x = s.exists ? (s.data() || {}) : null;
  if (!x || x.status === 'canceled') throw S.err(404, 'private', 'That private is not on the calendar any more.');
  const own = (who.keys || []).map(fold).some((k) => k === x.key || sameCoach(x.key, k));
  if (!own && !who.director) throw S.err(403, 'private', 'That private is on another coach.');
  if (!x.ackAt) await ref.set({ ackAt: CLOCK(), ackBy: who.email }, { merge: true });
  return { ok: true, id };
}
/* The directors of a coach: the directors of every group that lists the coach (groups/<id>.coaches, .directors: the Coach Board). */
async function directorsOf(db, coachName) {
  const out = new Set();
  try { const snap = await db.collection('groups').get(); snap.docs.forEach((d) => { const g = d.data() || {}; if ((Array.isArray(g.coaches) ? g.coaches : []).some((n) => sameCoach(fold(first(n)), coachName)) ) (Array.isArray(g.directors) ? g.directors : []).forEach((e) => out.add(String(e).toLowerCase())); }); } catch (e) { /* none set */ }
  return Array.from(out);
}
/* Every 15 minutes: privates a family booked that the coach has not marked Received. The coach is reminded after one hour and
   again after three; after six hours, or once the lesson is within three hours, the coach's director is told, once. Between
   9 pm and 6 am nobody is written to unless the lesson is within twelve hours. Pure of clocks: `now` comes in. */
function chaseStep(x, now, hoursToLesson, hourET) {
  if (!x || x.status === 'canceled' || x.ackAt || hoursToLesson <= 0) return null;
  const age = (now - Number(x.at || now)) / 36e5; const night = hourET >= 21 || hourET < 6; if (night && hoursToLesson > 12) return null;
  if (!x.dirAt && (age >= 6 || (hoursToLesson <= 3 && age >= 0.5))) return 'director';
  const n = Number(x.nudges || 0); if (n === 0 && age >= 1) return 'coach'; if (n === 1 && age >= 3) return 'coach';
  return null;
}
async function chase(db, now, deps, log) {
  const today = CAL.todayET(new Date(now)); const n = nowET(now); const out = { coach: 0, director: 0 };
  let docs = []; try { docs = (await db.collection('familyPrivates').where('date', '>=', today).get()).docs; } catch (e) { return out; }
  for (const d of docs) {
    const x = d.data() || {}; const hoursToLesson = (new Date(x.date + 'T00:00:00Z').getTime() - new Date(n.date + 'T00:00:00Z').getTime()) / 36e5 + Number(x.start) - n.h;
    const step = chaseStep(x, now, hoursToLesson, Math.floor(n.h)); if (!step) continue;
    const when = whenText(x.date, Number(x.start)); const where = x.court ? ', ' + COURTS.nameOf(x.court) : '';
    try {
      if (step === 'coach') { await d.ref.set({ nudges: Number(x.nudges || 0) + 1, nudgeAt: now }, { merge: true }); if (deps && deps.tellCoach) await deps.tellCoach(x.coach, `${Number(x.nudges || 0) >= 1 ? 'Second reminder' : 'Reminder'}: you have a private with ${x.playerName}, ${when}${where}. It is confirmed. Open your Calendar and tap Received.`); out.coach++; }
      else { await d.ref.set({ dirAt: now }, { merge: true }); const dirs = await directorsOf(db, x.coach); const text = `${first(x.coach)} has not marked a private as received: ${x.playerName}, ${when}${where}. It is confirmed with the family. Please make sure ${first(x.coach)} knows.`;
        if (deps && deps.tellDirectors) await deps.tellDirectors(dirs, text, x.coach); out.director++; }
      if (log) log(step + ' ' + d.id);
    } catch (e) { /* the next run tries again */ }
  }
  return out;
}

/* The front desk's list: what families booked and is not on a court yet. */
async function deskList(db) {
  const today = CAL.todayET(); const out = [];
  try { const snap = await db.collection('familyPrivates').where('date', '>=', today).get();
    snap.docs.forEach((d) => { const x = d.data() || {}; if (x.status === 'canceled') return; if (x.court) return;   /* it already holds a court */ out.push({ id: d.id, player: x.player, playerName: x.playerName, coach: x.coach, kind: x.kind, kindLabel: KINDS[x.kind] || 'Private', date: x.date, start: Number(x.start), dur: x.dur || 60, time: fmtT(Number(x.start)), status: x.status || 'booked', by: x.by || '' }); }); } catch (e) { /* none */ }
  /* lessons given and not billed yet (brief c-5): the last 14 days up to today, for the Admin "Lesson done" and "No-show" buttons */
  const bill = []; const nowH = nowET().h;
  try { const from = CAL.addDays(today, -14); const snap = await db.collection('familyPrivates').where('date', '>=', from).get();
    snap.docs.forEach((d) => { const x = d.data() || {}; if (x.status === 'canceled' || x.date > today || (x.bill && x.bill.state)) return; if (x.date === today && Number(x.start) > nowH) return;   /* today's lesson that has not started is upcoming, not given (row 331) */ const cents = Number(x.cents) || centsOf(x.dur, x.coach);
      bill.push({ id: d.id, playerName: x.playerName, coach: x.coach, kindLabel: KINDS[x.kind] || 'Private', date: x.date, start: Number(x.start), dur: x.dur || 60, time: fmtT(Number(x.start)), price: cents ? usd(cents) : '', ref: x.ref || refOf(d.id) }); }); } catch (e) { /* none */ }
  const byWhen = (a, b) => (a.date + String(a.start).padStart(5, '0')).localeCompare(b.date + String(b.start).padStart(5, '0'));
  /* every family private still to come, with or without a court, for the Admin "Upcoming" list (row 331: it said "No privates booked yet" while one was booked) */
  const upcoming = [];
  try { const snap = await db.collection('familyPrivates').where('date', '>=', today).get();
    snap.docs.forEach((d) => { const x = d.data() || {}; if (x.status === 'canceled' || (x.bill && x.bill.state)) return; if (x.date === today && Number(x.start) <= nowH) return;
      upcoming.push({ id: d.id, player: x.player, playerName: x.playerName, coach: x.coach, kindLabel: KINDS[x.kind] || 'Private', date: x.date, start: Number(x.start), dur: x.dur || 60, time: fmtT(Number(x.start)), court: x.court || '', ref: x.ref || refOf(d.id) }); }); } catch (e) { /* none */ }
  return { list: out.sort(byWhen), bill: bill.sort(byWhen), upcoming: upcoming.sort(byWhen) };
}
async function deskMark(db, who, body) { const id = S.clean(body.id, 80); const ref = db.doc('familyPrivates/' + id); const s = await ref.get(); if (!s.exists) throw S.err(404, 'private', 'Not found.'); const st = body.status === 'canceled' ? 'canceled' : 'confirmed'; if (st === 'canceled') { try { await COURTS.release(db, id); } catch (e) { /* next time */ } } await ref.set({ status: st, markedBy: who.email, markedAt: CLOCK() }, { merge: true }); return { ok: true, status: st }; }

module.exports = { rateList, setRates, dayKind, settle, done, centsOf, roster, calDoc, privatesOf, nowET, config, whenText, first, fold, isDate, DOW3, KINDS, ranges, rangesOn, timesByDay, nextOpen, FAMILY_NOTICE, merge, academyHours, dayOf, sameCoach, fmtT, coaches, slotsFor, familySlots, familyCourts, familyBook, familyCancel, familyList, refOf, priceOf, week, setOff, deskList, deskMark, ack, chase, chaseStep, directorsOf,
  _clock: (f) => { CLOCK = f || (() => Date.now()); ROSTER = null; LABELS = null; }, _reset: () => { ROSTER = null; LABELS = null; } };
