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
/* R-015 (Antonio, Dec 17, 2026: yes): a walk-in is added from search with a billing choice. Nothing is charged here: the choice is
   written down for the Admin page, which bills a drop-in and sees what waits for approval. Free is approved by an owner (R-012). */
const BILLING = { package: 'Package session', dropin: 'Drop-in', free: 'Free', tryout: 'Try-out', guest: 'Guest', swap: 'Day swap' };
/* THE THREE CHOICES (owners, Antonio and Lorenzo, Dec 20, 2026): when a coach adds a player who is not on the list he picks one of three.
     GUEST    free, nothing happens.
     TRY-OUT  free for the one day; Admin is told so it is followed up.
     CLIENT   the app works it out: a 10-pack with a session left: one comes off it. On a monthly plan, on a day that is not his: the
              first two times in a month the day is swapped, no charge, and the family gets a notice that shows the drop-in price; the
              third time the drop-in fee of that program is charged (that evening, by the payment side). A client with neither pays the drop-in.
   The coach never picks how it is paid any more. The older choices (package, dropin, free, tryout) are still taken from an older page. */
const KINDS = { guest: 'Guest', tryout: 'Try-out', client: 'Client' };
const SWAPS_A_MONTH = 2;
async function clientBilling(db, p, today) {
  let pk = null; try { pk = await require('./family').packOf(db, p, today); } catch (e) { pk = null; }
  if (pk && pk.left > 0) return { billing: 'package', why: 'One session comes off the package.' };
  const en = p.enroll || {}; const pg = require('./program').of(p); const monthly = (pg.hasPlan || !!en.plan) && !pg.bySession && en.kind !== 'package';   // F-124: a plan brought over from Play by Point is a plan too
  if (!monthly) return { billing: 'dropin', why: 'No package and no monthly plan: the drop-in is charged.' };
  let n = 0; try { (await db.collection('coachWalkins').where('pid', '==', p.id).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.billing === 'swap' && String(x.date || '').slice(0, 7) === today.slice(0, 7)) n++; }); } catch (e) { n = 0; }
  if (n < SWAPS_A_MONTH) return { billing: 'swap', swapNo: n + 1, why: `Day swap ${n + 1} of ${SWAPS_A_MONTH} this month: no charge.` };
  return { billing: 'dropin', why: `Already ${SWAPS_A_MONTH} day swaps this month: the drop-in is charged.` };
}
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const markId = (date, key, pid) => `${date}_${String(key).slice(0, 60)}_${pid}`.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 200);

async function build(db, who, date) {
  const r = await SCHED.rainSessions(db, date); const sc = await SCHED.scope(db, who);
  const roster = await CC.roster(db); const byId = new Map(roster.map((p) => [p.id, p]));
  const mineIs = (p) => !!p && [p.coach, p.coach2, p.coach3].some((c) => c && sc.keys.some((k) => CC.sameCoach(k, c)));
  let days = []; try { days = (await db.collection('familyDays').where('date', '==', r.date).get()).docs.map((d) => d.data() || {}); } catch (e) { days = []; }
  let marks = []; try { marks = (await db.collection('coachMarks').where('date', '==', r.date).get()).docs.map((d) => d.data() || {}); } catch (e) { marks = []; }
  let walk = []; try { walk = (await db.collection('coachWalkins').where('date', '==', r.date).get()).docs.map((d) => Object.assign({ wid: d.id }, d.data() || {})); } catch (e) { walk = []; }
  const away = new Map(days.filter((d) => d.kind === 'away').map((d) => [d.player, d]));
  const extra = days.filter((d) => d.kind === 'makeup'); const bookedToday = new Set(days.filter((d) => d.kind === 'book').map((d) => d.player)); const PG = require('./program');
  const all = sc.level !== 'coach';
  const sessions = r._full.map((s) => {
    const players = s.players.map((p) => ({ id: p.id, name: p.name || '' }));
    /* a make-up or an extra session picked for today goes on the list of the child's own program hours */
    for (const x of extra) { const p = byId.get(x.player); if (!p || players.some((q) => q.id === p.id)) continue; const en = p.enroll || {}; const rs = CC.ranges((en.pbp && en.pbp.time) || en.time || ''); const fits = rs.length ? rs.some((t) => t[0] === s.start && t[1] === s.end) : false; if (fits) players.push({ id: p.id, name: p.name || '', extra: x.pack ? 'Extra session' : 'Make-up' }); }
    /* walk-ins a coach added to this session (R-015): on the list with their billing choice, marked Present when added */
    for (const w of walk) { if (w.key !== s.key || players.some((q) => q.id === w.pid)) continue; players.push({ id: w.pid, name: w.name || '', walkin: w.wid, flag: w.billing === 'tryout' ? 'TRY-OUT' : w.billing === 'guest' ? 'GUEST' : w.billing === 'dropin' ? 'DROP-IN' : w.billing === 'free' && w.status === 'approved' ? 'FREE' : '', extra: 'Walk-in · ' + (BILLING[w.billing] || w.billing) + (w.status === 'needs_approval' ? ' · waiting for approval' : w.status === 'declined' ? ' · not approved' : '') }); }
    /* App Testing, Dec 17 9:41 PM: a walk-in who had said "Not coming" for the day read "Not coming" on the roster. The walk-in is the later word: the player is here. */
    /* F-124 (Dec 22, 2026): a child who books by the session has no fixed days. The name stays on the list, last, so a coach can mark it with
       one tap, and it is counted as expected only on a day the family booked. Admin, Attendance already worked this way. */
    const loose = (p) => !p.walkin && !p.extra && !bookedToday.has(p.id) && PG.bySession(byId.get(p.id));
    const rows = players.map((p) => { const a = p.walkin ? null : away.get(p.id); const m = marks.find((k) => k.key === s.key && k.player === p.id);
      return Object.assign({ id: p.id, name: p.name, mine: mineIs(byId.get(p.id)), away: !!a, ...(loose(p) ? { bySession: true } : {}), note: a ? 'Not coming (told the academy)' : p.extra || '', mark: m ? m.mark : '', by: m ? m.byName || '' : '' }, p.walkin ? { walkin: p.walkin } : {}, (() => { const f = [require('./comp').labelOf(byId.get(p.id)), p.flag || (p.extra === 'Make-up' ? 'MAKE-UP' : ''), loose(p) ? 'BY SESSION' : ''].filter((v, i, l) => v && l.indexOf(v) === i); return f.length ? { flags: f } : {}; })(), Number((byId.get(p.id) || {}).utr) > 0 ? { utr: Number(byId.get(p.id).utr) } : {}); })
      .sort((x, y) => (x.bySession ? 1 : 0) - (y.bySession ? 1 : 0) || x.name.localeCompare(y.name));
    const rc = (r.sessions.find((k) => k.key === s.key) || {}).called || null;
    return { key: s.key, label: s.label, from: s.from, to: s.to, start: s.start, hours: (r.sessions.find((k) => k.key === s.key) || {}).hours || 0, rain: rc, players: rows, marked: rows.filter((x) => x.mark).length, expected: rows.filter((x) => !x.away && (!x.bySession || x.mark)).length };
  }).filter((s) => all || s.players.some((p) => p.mine)).sort((a, b) => a.start - b.start);
  const off = SCHED.dayOff(r.date);
  return Object.assign({ date: r.date, today: CAL.todayET(), level: sc.level, sessions, marks: MARKS, billing: BILLING, kinds: KINDS }, off ? { off: off.note } : {});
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

/* Walk-in, step 1: find the player. Names only; two letters at least. */
async function search(db, who, body) {
  const q = S.clean(body && body.q, 40).toLowerCase(); if (q.length < 2) return { players: [] };
  const list = (await CC.roster(db)).filter((p) => String(p.name || '').toLowerCase().includes(q)).sort((a, b) => String(a.name).localeCompare(String(b.name))).slice(0, 8);
  return { players: list.map((p) => ({ id: p.id, name: p.name || '', group: require('./program').labelOf(p) || require('./roster').GROUP_LABEL[p.group] || '', pack: (Array.isArray(p.purchases) ? p.purchases : []).some((x) => x && x.kind === 'pack') })) };
}

/* Walk-in, step 2: put the player on today's session with the billing choice. A player of the roster by id, or somebody new by
   name (drop-in, free or tryout only). The player is marked Present, since a walk-in is a person standing on the court. */
async function walkin(db, who, body, opts) {
  const today = (opts && opts.today) || CAL.todayET(); const date = isDate(body && body.date) ? body.date : today;
  if (date !== today && date !== CAL.addDays(today, -1)) throw S.err(400, 'date', 'A walk-in is added on the day.');
  const kind = String((body && body.kind) || '').toLowerCase(); let billing = String((body && body.billing) || '').toLowerCase(); let why = '', swapNo = 0;
  if (kind) { if (!KINDS[kind]) throw S.err(400, 'kind', 'Choose Guest, Try-out or Client.'); billing = kind === 'client' ? 'client' : kind; }
  else if (!BILLING[billing] || billing === 'guest' || billing === 'swap') throw S.err(400, 'billing', 'Choose Guest, Try-out or Client.');
  const view = await build(db, who, date); const ses = view.sessions.find((x) => x.key === String((body && body.key) || ''));
  if (!ses) throw S.err(404, 'session', 'That session is not on your roster.');
  const pid = S.clean(body && body.player, 60); let name = S.clean(body && body.name, 60); let p = null;
  if (pid) { p = (await CC.roster(db)).find((x) => x.id === pid); if (!p) throw S.err(404, 'player', 'That player is not on the roster.'); name = p.name || name; }
  else if (name.length < 2) throw S.err(400, 'name', 'Pick a player or type the name.');
  if (!pid && billing === 'package') throw S.err(400, 'billing', 'A package belongs to a player on the roster. Choose drop-in, free or tryout.');
  if (billing === 'client') { if (!p) throw S.err(400, 'client', 'A client is a player on the roster: find the name in the list. Somebody new is a Guest or a Try-out.'); const cb = await clientBilling(db, p, today); billing = cb.billing; why = cb.why; swapNo = cb.swapNo || 0; }
  const id = pid || ('guest-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40));
  if (ses.players.some((x) => x.id === id)) throw S.err(409, 'on_list', name + ' is already on this session.');
  if (billing === 'package') { let pk = null; try { pk = await require('./family').packOf(db, p, today); } catch (e) { pk = null; }
    if (!pk || !(pk.left > 0)) throw S.err(409, 'no_package', name + ' has no package session left. Choose drop-in, or free (needs approval).'); }
  const status = billing === 'free' ? 'needs_approval' : billing === 'dropin' ? 'to_bill' : billing === 'package' ? 'to_take' : 'ok';
  const wid = markId(date, ses.key, id); const by = who.name || who.email || '';
  await db.doc('coachWalkins/' + wid).set(Object.assign({ date, key: ses.key, session: ses.label, from: ses.from, to: ses.to, pid: id, guest: !pid, name, billing, status, note: S.clean(body && body.note, 200), by: who.email || '', byName: by, at: Date.now() }, kind ? { kind } : {}, swapNo ? { swapNo } : {}));
  await db.doc('coachMarks/' + wid).set({ date, key: ses.key, session: ses.label, from: ses.from, to: ses.to, player: id, playerName: name, mark: 'present', away: false, walkin: true, by: who.email || '', byName: by, at: Date.now() });
  /* a try-out is followed up: Admin is told at once (owners, Dec 20, 2026) */
  if (billing === 'tryout' && opts && opts.tellDesk) { try { await opts.tellDesk(`Try-out: ${name} came to ${ses.label} ${ses.from} today, added by ${by}. Free for the day. Please follow up with the family.`); } catch (e) { /* the record is there */ } }
  return { ok: true, id: wid, player: id, name, billing, kind, words: BILLING[billing], why, swapNo, status, by, session: ses.label, from: ses.from };
}

/* A walk-in added on the ADMIN attendance list (Fix Log rows 357 and 358, Dec 19, 2026). Until now only the coach's phone roster wrote
   the walk-in record, so a drop-in posted by Admin never got the parent's heads-up, the payment link or the 8 PM charge.
   This writes the same record (coachWalkins), always as a drop-in, marked desk: true. No roster mark: the Admin list is its own record.
   A wrong-day player approved as a swap never comes here (the page does not bill it), and neither does a pack, free, guest-of-the-house
   or tryout player. The caller decides whether the record stays (lib/walkpay.js: only a family billed in the app). */
const DESK = (who) => !!(who && (who.owner || who.admin || who.director || who.role === 'desk'));
async function deskWalkin(db, who, body, opts) {
  if (!DESK(who)) throw S.err(403, 'admin', 'Admin only.');
  const today = (opts && opts.today) || CAL.todayET(); const date = isDate(body && body.date) ? body.date : today;
  if (date !== today && date !== CAL.addDays(today, -1)) throw S.err(400, 'date', 'A walk-in is billed on the day, or the day after.');
  const key = 'desk-' + S.clean(body && body.key, 60).replace(/[^A-Za-z0-9_-]/g, ''); if (key === 'desk-') throw S.err(400, 'session', 'Which session?');
  const pid = S.clean(body && body.player, 60); let name = S.clean(body && body.name, 60);
  if (pid) { if (!/^[A-Za-z0-9_-]{1,60}$/.test(pid)) throw S.err(400, 'player', 'Which player?'); const p = await db.doc('players/' + pid).get(); if (!p.exists) throw S.err(404, 'player', 'That player is not on the roster.'); name = (p.data() || {}).name || name; }
  else if (name.length < 2) throw S.err(400, 'name', 'Pick a player or type the name.');
  const id = pid || ('guest-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40));
  const wid = markId(date, key, id); const ref = db.doc('coachWalkins/' + wid); const had = await ref.get();
  if (had.exists) return { ok: true, id: wid, player: id, name, again: true };   // posted, reopened and posted again: the same record, the parent is not told twice
  const email = pid ? '' : String((body && body.email) || '').trim().toLowerCase(); const phone = pid ? '' : String((body && body.phone) || '').replace(/[^\d+]/g, '').slice(0, 20);
  const doc = { date, key, session: S.clean(body && body.session, 80), from: S.clean(body && body.time, 40), to: '', pid: id, guest: !pid, name, billing: 'dropin', status: 'to_bill', desk: true, note: '', by: who.email || '', byName: who.name || who.email || '', at: Date.now() };
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) doc.email = email; if (phone.replace(/\D/g, '').length >= 10) doc.phone = phone;
  await ref.set(doc);
  return { ok: true, id: wid, player: id, name };
}
/* Why a drop-in posted by Admin was not kept as a walk-in record, in words for the Admin page (App Testing, Dec 19: the page fell back to
   'queued for the front desk' with no reason). The engine writes its own reason on the record (pay.why, lib/walkpay.js); when it wrote
   none, the record tells which condition failed. Kept: no reason. Never a family's contact details. */
function deskWhy(rec, kept, failed) {
  if (kept) return '';
  const d = rec || {}; const pay = d.pay || {};
  if (pay.why) return String(pay.why).slice(0, 160);
  if (failed || !rec) return 'The payment line could not be prepared. Admin bills it.';
  if (d.inApp !== true) return 'No parent e-mail on file for this player. Admin bills it.';   // a family that is not billed in the app always carries pay.why; without it, the engine found nobody to tell
  if (pay.amount == null) return 'No drop-in price for this session. Admin charges it.';
  return 'Admin bills it.';
}
/* The Admin list was reopened, or the family is not billed in the app: the record goes, unless it is already paid or billed. */
async function deskWalkout(db, who, body) {
  if (!DESK(who)) throw S.err(403, 'admin', 'Admin only.');
  const out = { ok: true, removed: 0, kept: 0 }; let docs = [];
  const one = S.clean(body && body.id, 200);
  if (one) { const s = await db.doc('coachWalkins/' + one).get(); if (s.exists) docs = [s]; }
  else { const date = isDate(body && body.date) ? body.date : ''; const key = 'desk-' + S.clean(body && body.key, 60).replace(/[^A-Za-z0-9_-]/g, ''); if (!date || key === 'desk-') throw S.err(400, 'session', 'Which list?');
    docs = (await db.collection('coachWalkins').where('date', '==', date).get()).docs.filter((d) => (d.data() || {}).key === key); }
  for (const d of docs) { const w = d.data() || {}; if (w.desk !== true) continue; if (w.status === 'billed' || (w.pay && w.pay.state === 'paid')) { out.kept++; continue; } await db.doc('coachWalkins/' + d.id).delete(); out.removed++; }
  return out;
}

/* Taken off again, the same day, by whoever sees the session: the walk-in and its mark both go. */
async function walkout(db, who, body, opts) {
  const today = (opts && opts.today) || CAL.todayET(); const wid = S.clean(body && body.id, 200); if (!wid) throw S.err(400, 'id', 'Which walk-in?');
  const snap = await db.doc('coachWalkins/' + wid).get(); if (!snap.exists) throw S.err(404, 'walkin', 'That walk-in is not there any more.');
  const w = snap.data() || {}; if (w.date < CAL.addDays(today, -1)) throw S.err(400, 'date', 'That day is closed. Ask a director to correct it.');
  const view = await build(db, who, w.date); if (!view.sessions.some((x) => x.key === w.key)) throw S.err(404, 'session', 'That session is not on your roster.');
  if (w.status === 'billed') throw S.err(409, 'billed', 'This walk-in is already billed. Ask the front desk.');
  await db.doc('coachWalkins/' + wid).delete(); await db.doc('coachMarks/' + wid).delete();
  return { ok: true, id: wid };
}

/* Free needs an owner (R-012: approved only by an owner, never billed, still counted in attendance). */
async function decide(db, who, body) {
  if (!who || who.owner !== true) throw S.err(403, 'owner', 'Owners only.');
  const wid = S.clean(body && body.id, 200); const ref = db.doc('coachWalkins/' + wid); const snap = await ref.get(); if (!wid || !snap.exists) throw S.err(404, 'walkin', 'That walk-in is not there any more.');
  if ((snap.data() || {}).billing !== 'free') throw S.err(400, 'billing', 'Only a free walk-in waits for approval.');
  const ok = !(body && body.ok === false);
  await ref.set({ status: ok ? 'approved' : 'declined', decidedBy: who.email || '', decidedAt: Date.now() }, { merge: true });
  return { ok: true, id: wid, status: ok ? 'approved' : 'declined' };
}

/* The Admin page writes down that it billed a drop-in or took the package session (it does the billing itself; nothing is charged here). */
async function settle(db, who, body) {
  const wid = S.clean(body && body.id, 200); const ref = db.doc('coachWalkins/' + wid); const snap = await ref.get(); if (!wid || !snap.exists) throw S.err(404, 'walkin', 'That walk-in is not there any more.');
  const w = snap.data() || {}; if (w.status !== 'to_bill' && w.status !== 'to_take') throw S.err(400, 'status', 'Nothing to settle on this walk-in.');
  await ref.set({ status: w.status === 'to_bill' ? 'billed' : 'taken', settledBy: who.email || '', settledAt: Date.now() }, { merge: true });
  return { ok: true, id: wid, status: w.status === 'to_bill' ? 'billed' : 'taken' };
}

/* R-016 (Antonio, Dec 17, 2026): a roster nobody has touched 20 minutes after the session started is said, once,
   to the coaches of that session on their phone. Admin hears at the end of the day (dayEnd).
   Quiet when: any player is marked, the session got a rain call, the Admin page already posted a list that day for one of its
   players, or everybody told the academy they are not coming. Pure of the clock: `now` is given. deps: tellCoach(name, text), tellDesk(text). */
/* Antonio, Dec 17, 2026, 10:46 PM: "do a 20-minute attendance reminder… I wouldn't send it to the admin until the end of the day,
   just to make sure that, if there are any adjustments, fewer people are late." So: the coach is reminded 20 minutes in; Admin
   hears nothing during the day and gets one summary at 8:00 PM of the sessions still not marked. */
const ALERT_AFTER = 20 / 60;   // hours after the start
const DAY_END = 20;            // 8:00 PM Eastern: the one summary for Admin
const ALERT_UNTIL = 3;         // hours after the start: later than this the day's review catches it, nobody is buzzed
/* The alert is OFF until an owner switches it on (settings/attendance.alerts): it messages real coaches, so it starts the day the
   owners have told the coaches that attendance is marked on the phone. */
async function alertsOn(db) { try { const s = await db.doc('settings/attendance').get(); return s.exists && (s.data() || {}).alerts === true; } catch (e) { return false; } }
async function setAlerts(db, who, body) {
  if (!who || who.owner !== true) throw S.err(403, 'owner', 'Owners only.');
  const on = !!(body && body.on === true);
  await db.doc('settings/attendance').set({ alerts: on, alertsBy: who.email || '', alertsAt: Date.now() }, { merge: true });
  return { ok: true, on };
}
async function sweep(db, now, deps) {
  const t = CC.nowET(now); const date = t.date; const hour = t.h; const out = { date, alerted: [], skipped: 0, on: true };
  if (!(await alertsOn(db))) { out.on = false; return out; }
  if (!CAL.isTrainingDay(date)) return out;
  const r = await SCHED.rainSessions(db, date); const byId = new Map((await CC.roster(db)).map((p) => [p.id, p]));
  const due = r._full.filter((s) => hour >= s.start + ALERT_AFTER && hour < s.start + ALERT_UNTIL);
  if (!due.length) return out;
  const get = async (q) => { try { return (await q.get()).docs.map((d) => d.data() || {}); } catch (e) { return []; } };
  const [marks, days, sheets] = await Promise.all([get(db.collection('coachMarks').where('date', '==', date)), get(db.collection('familyDays').where('date', '==', date)), get(db.collection('sheets').where('date', '==', date))]);
  const away = new Set(days.filter((d) => d.kind === 'away').map((d) => d.player));
  const posted = new Set(); for (const sh of sheets) { if (!sh || !sh.posted || !sh.courts) continue; for (const c of Object.keys(sh.courts)) for (const e of (sh.courts[c] || [])) if (e && e.pid) posted.add(e.pid); }
  const called = new Set(r.sessions.filter((x) => x.called).map((x) => x.key));
  for (const s of due) {
    const expected = s.players.filter((p) => !away.has(p.id));
    if (!expected.length || called.has(s.key) || marks.some((m) => m.key === s.key) || expected.some((p) => posted.has(p.id))) { out.skipped++; continue; }
    const ref = db.doc('rosterAlerts/' + markId(date, s.key, 'x')); if ((await ref.get()).exists) { out.skipped++; continue; }
    const coaches = [...new Set(expected.map((p) => String((byId.get(p.id) || {}).coach || '').trim()).filter(Boolean))].slice(0, 6);
    const text = `Attendance is not marked yet: ${s.label}, ${s.from}. Open Calendar, Today's roster, and tap Present, Late or Absent.`;
    await ref.set({ date, key: s.key, session: s.label, from: s.from, to: s.to, coaches, expected: expected.length, at: now || Date.now() });   // written first: an alert is never sent twice
    const told = []; for (const c of coaches) { try { const h = deps && deps.tellCoach ? await deps.tellCoach(c, text) : null; if (h && h.how && h.how !== 'none') told.push(c); } catch (e) { /* next coach */ } }
    /* Admin is not told now: the coach has the rest of the day to mark it (see dayEnd) */
    await ref.set({ told }, { merge: true });
    out.alerted.push({ key: s.key, session: s.label, from: s.from, coaches, told });
  }
  return out;
}

/* The end of the day, once: the sessions of today that still have no mark, in one message for Admin. Same quiet rules as the
   reminder; a day with nothing left unmarked sends nothing. */
async function dayEnd(db, now, deps) {
  const t = CC.nowET(now); const date = t.date; const out = { date, sent: false, sessions: [] };
  if (t.h < DAY_END || !(await alertsOn(db)) || !CAL.isTrainingDay(date)) return out;
  const ref = db.doc('rosterAlerts/' + date + '_day'); if ((await ref.get()).exists) return out;
  const r = await SCHED.rainSessions(db, date); const byId = new Map((await CC.roster(db)).map((p) => [p.id, p]));
  const get = async (q) => { try { return (await q.get()).docs.map((d) => d.data() || {}); } catch (e) { return []; } };
  const [marks, days, sheets] = await Promise.all([get(db.collection('coachMarks').where('date', '==', date)), get(db.collection('familyDays').where('date', '==', date)), get(db.collection('sheets').where('date', '==', date))]);
  const away = new Set(days.filter((d) => d.kind === 'away').map((d) => d.player));
  const posted = new Set(); for (const sh of sheets) { if (!sh || !sh.posted || !sh.courts) continue; for (const c of Object.keys(sh.courts)) for (const e of (sh.courts[c] || [])) if (e && e.pid) posted.add(e.pid); }
  const called = new Set(r.sessions.filter((x) => x.called).map((x) => x.key));
  for (const s of r._full) { const expected = s.players.filter((p) => !away.has(p.id));
    if (!expected.length || called.has(s.key) || marks.some((m) => m.key === s.key) || expected.some((p) => posted.has(p.id))) continue;
    out.sessions.push({ key: s.key, session: s.label, from: s.from, coaches: [...new Set(expected.map((p) => String((byId.get(p.id) || {}).coach || '').trim()).filter(Boolean))].slice(0, 6) }); }
  await ref.set({ date, kind: 'day', sessions: out.sessions, at: now || Date.now() });
  if (!out.sessions.length) return out;
  try { if (deps && deps.tellDesk) { await deps.tellDesk(out.sessions.map((x) => `${x.session}, ${x.from}` + (x.coaches.length ? ` (${x.coaches.join(', ')})` : ''))); out.sent = true; } } catch (e) { /* the Attendance page still shows it */ }
  return out;
}

/* the sign-in e-mail of the staff member a coach name on a player record means (for the phone buzz) */
async function staffEmailFor(db, coachName) {
  const want = CC.fold(CC.first(coachName)); if (!want) return '';
  try { const snap = await db.collection('staff').where('active', '==', true).get();
    for (const d of snap.docs) { const r = d.data() || {}; if ([r.coachAs, CC.first(r.name)].map(CC.fold).filter(Boolean).includes(want)) return d.id; } } catch (e) { /* none */ }
  return '';
}

/* What the coaches marked on their phone on one day, for the Admin attendance board (handover item 1, Dec 17, 2026).
   Read only: the board shows these marks next to its own list and never writes them. No contact details, names and marks only. */
async function marksOn(db, date) {
  const d = isDate(date) ? date : CAL.todayET();
  let rows = []; try { rows = (await db.collection('coachMarks').where('date', '==', d).get()).docs.map((x) => x.data() || {}); } catch (e) { rows = []; }
  const marks = rows.filter((m) => m && m.player && MARKS[m.mark])
    .map((m) => ({ player: m.player, name: m.playerName || '', mark: m.mark, words: MARKS[m.mark], session: m.session || '', from: m.from || '', to: m.to || '', away: m.away === true, by: m.byName || '', at: m.at || 0 }))
    .sort((a, b) => a.at - b.at);
  let walk = []; try { walk = (await db.collection('coachWalkins').where('date', '==', d).get()).docs.map((x) => Object.assign({ id: x.id }, x.data() || {})); } catch (e) { walk = []; }
  const walkins = walk.map((w) => ({ id: w.id, player: w.pid || '', guest: w.guest === true, name: w.name || '', billing: w.billing || '', words: BILLING[w.billing] || '', status: w.status || '', session: w.session || '', from: w.from || '', to: w.to || '', by: w.byName || '', note: w.note || '', at: w.at || 0 })).sort((a, b) => a.at - b.at);
  /* R-016: the sessions that were alerted as not marked and still have no mark */
  let al = []; try { al = (await db.collection('rosterAlerts').where('date', '==', d).get()).docs.map((x) => x.data() || {}); } catch (e) { al = []; }
  /* Admin is shown them only once the day is over (8:00 PM, or any earlier day): during the day it is between the app and the coach */
  const nowT = CC.nowET(); const over = d < nowT.date || (d === nowT.date && nowT.h >= DAY_END);
  const alerts = !over ? [] : al.filter((a) => a && a.key && a.kind !== 'day' && !rows.some((m) => m.key === a.key)).map((a) => ({ key: a.key, session: a.session || '', from: a.from || '', coaches: a.coaches || [], told: a.told || [], at: a.at || 0 })).sort((a, b) => a.at - b.at);
  return { date: d, marks, walkins, alerts, alertsOn: await alertsOn(db) };
}

/* F-116 (Dec 20, 2026): one player's walk-ins for the Admin player card, newest first. Read only; the money fields are the ones the
   8 PM charge (walkpay.js, Parents and Payments) writes on the record. */
async function playerWalkins(db, pid) {
  const id = S.clean(pid, 200); if (!id) throw S.err(400, 'player', 'Which player?');
  let docs = []; try { docs = (await db.collection('coachWalkins').where('pid', '==', id).get()).docs; } catch (e) { docs = []; }
  const cents = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v) : null);
  const walkins = docs.map((d) => { const w = d.data() || {}; const pay = w.pay || {};
    return { id: d.id, date: w.date || '', session: w.session || '', from: w.from || '', billing: w.billing || '', status: w.status || '', desk: w.desk === true,
      by: w.byName || '', billedBy: w.billedBy || '', at: w.at || 0,
      pay: { state: pay.state || '', amountCents: cents(pay.due != null ? pay.due * 100 : (pay.amount != null ? pay.amount * 100 : null)), paidCents: cents(pay.paidCents), refundedCents: cents(pay.refundedCents) } }; })
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.at - a.at)).slice(0, 30);
  return { player: id, walkins };
}

module.exports = { clientBilling, KINDS, SWAPS_A_MONTH, playerWalkins, deskWalkin, deskWalkout, deskWhy, roster, mark, marksOn, sweep, dayEnd, alertsOn, setAlerts, staffEmailFor, ALERT_AFTER, DAY_END, search, walkin, walkout, decide, settle, MARKS, BILLING, markId };
