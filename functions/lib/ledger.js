'use strict';
/* The session ledger (plan R-001, Dec 16, 2026): one record per player per package per month, and the one place that says what
   happened to every session: issued, booked, attended, skipped with a credit, skipped late, no-show, make-up, rain credit.
   "Sessions left", billing and payroll are meant to read from here and nowhere else.

   Step 1 (this file): the ledger is DERIVED from what the app already keeps, so nothing new is written and nothing changes for a
   family yet:
     players/<id>.enroll.days          the days of the package (Mon, Wed…)            → issued
     familyDays (kind away|makeup|book) what the family told us in the app             → credit / late / make-up / booked
     sheets (posted attendance lists)   what the coach marked on the court             → attended / no-show
     rainDays (date, credit)            a rain call that gives a credit (R-020, later) → rain
   Each line: { date, type, state, credit, source }.
     type:  'session' (a day of the package), 'makeup', 'booked' (a by-the-session player's pick)
     state: 'upcoming' | 'attended' | 'credit' (canceled in time) | 'late' (canceled late, no credit) | 'noshow'
            | 'rain' | 'unmarked' (the day passed and the coach's list says nothing)                                     */
const CAL = require('./calendar');
const DOW3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const cap3 = (d) => { const x = String(d || '').slice(0, 3).toLowerCase(); return x ? x[0].toUpperCase() + x.slice(1) : ''; };
const isMonth = (v) => /^\d{4}-\d{2}$/.test(String(v || ''));
const pad = (n) => String(n).padStart(2, '0');
const RULES = Object.assign({ no_show_credit: false }, (CAL.RULES && CAL.RULES.makeup) || {});

function trainDays(p) { const en = (p && p.enroll) || {}; return (Array.isArray(en.days) ? en.days : []).map(cap3).filter((d) => DOW3.includes(d)); }
function isFlex(p) { const en = (p && p.enroll) || {}; return !!(en.pbp && en.pbp.bySession) || en.kind === 'pack'; }
function packageOf(p) { const en = (p && p.enroll) || {}; return { program: en.program || p.group || '', plan: en.plan || '', days: trainDays(p), bySession: isFlex(p), from: en.start || en.from || '' }; }

/* what the coach's posted lists say about one player on each date of the month: 'present' | 'noshow' */
function marksOf(sheets, pid) {
  const out = {};
  for (const s of (sheets || [])) {
    if (!s || !s.posted || !s.courts || !s.date) continue;
    let present = false;
    for (const court of Object.keys(s.courts)) for (const e of (s.courts[court] || [])) if (e && e.pid === pid && e.present) present = true;
    const noshow = !!(s.recon && Array.isArray(s.recon.noshow) && s.recon.noshow.includes(pid));
    if (present) out[s.date] = 'present'; else if (noshow && out[s.date] !== 'present') out[s.date] = 'noshow';
  }
  return out;
}

/* The ledger of one player for one month ('YYYY-MM'). Pure: give it the player, the family's day changes, the posted lists and
   the rain days, get the lines and the totals back. `today` is 'YYYY-MM-DD' in Eastern time. */
function monthLedger(player, month, src, today) {
  if (!isMonth(month)) throw new Error('month must be YYYY-MM');
  const p = player || {}; const pid = p.id; const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7)) - 1;
  const inM = (d) => String(d || '').slice(0, 7) === month;
  const days = ((src && src.days) || []).filter((d) => d && inM(d.date));
  const marks = marksOf(((src && src.sheets) || []).filter((s) => s && inM(s.date)), pid);
  /* the coach's marks from the phone roster (R-017, Dec 17, 2026): they fill the days the Admin page has not posted for this player */
  for (const m of ((src && src.coach) || [])) { if (!m || m.player !== pid || !inM(m.date) || marks[m.date]) continue; if (m.mark === 'present' || m.mark === 'late') marks[m.date] = 'present'; else if (m.mark === 'absent' && m.away !== true) marks[m.date] = 'noshow'; }
  const rain = new Set(((src && src.rain) || []).filter((r) => r && inM(r.date) && r.credit !== false).map((r) => r.date));
  const away = {}; const makeup = new Set(); const booked = new Set(); const extra = new Set();   // extra: a session from a package for a child on a plan (uses no credit)
  for (const d of days) { if (d.kind === 'away') away[d.date] = d.late ? 'late' : 'credit'; else if (d.kind === 'makeup' && d.pack === true) extra.add(d.date); else if (d.kind === 'makeup') makeup.add(d.date); else if (d.kind === 'book') booked.add(d.date); }
  /* credits the academy gave by hand (Admin, Add a credit): they count in their month like a credit from a canceled session. A rain credit is already counted from the rain day. */
  /* App Testing, Dec 17 (Home said 2 credits, Admin said 1): a credit from a coach's rain call is kept with the hand-added credits
     (source 'rain'); the rain days list this ledger also reads was never filled by the rain call, so those credits were missing here.
     They count now, unless the same day is already a rain day in that list (never twice). */
  const granted = ((src && src.credits) || []).filter((c) => c && inM(c.date) && ((c.source || 'admin') !== 'rain' || !rain.has(c.date))).length;
  /* a player who trains every day the program runs earns no make-up from a day of their own (the same rule Home uses) */
  let everyDay = false; try { everyDay = require('./family').everyDay(p); } catch (e) { everyDay = false; }
  const pk = packageOf(p); const lines = [];
  const stateOf = (date) => (marks[date] === 'present' ? 'attended' : marks[date] === 'noshow' ? 'noshow' : date >= today ? 'upcoming' : 'unmarked');
  if (!pk.bySession) {
    for (let d = 1; d <= CAL.daysInMonth(y, m); d++) {
      const date = `${month}-${pad(d)}`;
      if (pk.from && date < pk.from) continue;                       // the package had not started
      if (!pk.days.includes(DOW3[CAL.dow(date)]) || !CAL.isTrainingDay(date)) continue;
      let state;
      if (marks[date] === 'present') state = 'attended';             // the court wins: a player who came is a player who came
      else if (rain.has(date)) state = 'rain';
      else if (away[date]) state = away[date];
      else state = stateOf(date);
      lines.push({ date, type: 'session', state, credit: (state === 'credit' && !everyDay) || state === 'rain' || (state === 'noshow' && !!RULES.no_show_credit), source: state === 'attended' || state === 'noshow' ? 'coach' : state === 'rain' ? 'rain' : away[date] ? 'family' : 'package' });
    }
    /* App Testing, Dec 17 (Leo: Home 2 credits, Admin 1): a day the family canceled in time while it WAS a training day keeps its
       credit after the plan's days change. Home counts it; here it had no line because the day is not in today's plan. It gets its own
       line ('away'), so it is seen and counted, and the sessions issued for the month stay what the current plan gives. */
    for (const date of Object.keys(away)) { if (lines.some((l) => l.date === date && l.type === 'session')) continue; if (rain.has(date)) continue;
      lines.push({ date, type: 'away', state: away[date], credit: away[date] === 'credit' && !everyDay, source: 'family', note: 'not a day of the current plan' }); }
  } else {
    for (const date of booked) lines.push({ date, type: 'booked', state: stateOf(date), credit: false, source: 'family' });
  }
  for (const date of makeup) lines.push({ date, type: 'makeup', state: stateOf(date), credit: false, source: 'family' });
  for (const date of extra) lines.push({ date, type: 'extra', state: stateOf(date), credit: false, source: 'family' });
  lines.sort((a, b) => CAL.cmp(a.date, b.date) || (a.type < b.type ? -1 : 1));
  const n = (f) => lines.filter(f).length;
  const sess = (l) => l.type === 'session' || l.type === 'booked';
  const totals = {
    issued: n(sess),
    booked: n((l) => l.state === 'upcoming'),
    attended: n((l) => l.state === 'attended'),
    credit: n((l) => l.type === 'session' && l.state === 'credit'),
    late: n((l) => l.state === 'late'),
    noshow: n((l) => l.state === 'noshow'),
    rain: n((l) => l.state === 'rain'),
    makeup: n((l) => l.type === 'makeup'),
    unmarked: n((l) => l.state === 'unmarked')
  };
  const earned = n((l) => l.credit) + granted; totals.granted = granted; totals.extra = n((l) => l.type === 'extra');
  totals.creditsLeft = Math.max(0, earned - totals.makeup);            // same month only: what is not used by the last day is gone
  totals.left = n((l) => sess(l) && l.state === 'upcoming') + n((l) => (l.type === 'makeup' || l.type === 'extra') && l.state === 'upcoming') + totals.creditsLeft;
  return { player: pid || '', name: p.name || '', month, label: CAL.monthLabel(y, m), package: pk, lines, totals };
}

/* read what the ledger needs and build it */
async function forPlayer(db, pid, month, today) {
  const snap = await db.doc('players/' + pid).get();
  if (!snap.exists) { const e = new Error('No such player.'); e.status = 404; e.code = 'no_player'; throw e; }
  const from = `${month}-01`, to = `${month}-31`;
  const get = async (q) => { try { return (await q.get()).docs.map((d) => d.data() || {}); } catch (e) { return []; } };
  const [days, sheets, rain, credits, coach] = await Promise.all([
    get(db.collection('familyDays').where('player', '==', pid)),
    get(db.collection('sheets').where('date', '>=', from).where('date', '<=', to)),
    get(db.collection('rainDays').where('date', '>=', from).where('date', '<=', to)),
    get(db.collection('familyCredits').where('player', '==', pid)),
    get(db.collection('coachMarks').where('date', '>=', from).where('date', '<=', to))
  ]);
  const out = monthLedger(Object.assign({ id: pid }, snap.data()), month, { days, sheets, rain, credits, coach }, today);
  /* R-001, one count (Dec 17, 2026): the package sessions left come from the same function the family's Home uses, so Admin and the
     parent can never see two different numbers. null when the player has no package. */
  try { const pk = await require('./family').packOf(db, Object.assign({ id: pid }, snap.data()), today || CAL.todayET()); out.pack = pk ? { left: pk.left, of: pk.of, expires: pk.expires || '', addOn: pk.addOn === true } : null; } catch (e) { out.pack = null; }
  return out;
}

module.exports = { monthLedger, forPlayer, marksOf, packageOf };
