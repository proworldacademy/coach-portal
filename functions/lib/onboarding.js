/* A NEW FAMILY, FROM PAYMENT TO THE FIRST MONTHS (owners, Dec 21 and 22, 2026; project page claude/app-prompt-tryouts-onboarding.md, "Enrollment").

   One document per new player, onboarding/<player>, opened when an enrollment is paid in the app (the ledger, enrollments/<id>, from
   LIVE_FROM on; a player who was already training is not opened again). Every step is a box with who ticked it and when.
     start date   confirmed only when the payment AND the signed waiver are in. Until then players/<id>.startHeld is true and the child is
                  on no roster (lib/coachcal.js roster, Admin attendance). 24 hours without a waiver: the director and Gonzalo are told, once.
     day before   the coach gets the player brief; the director gets the gift package task (with the size, or a word that it is missing)
     day 7        assessment created, plan in the portal, the director went over it. Anything open at 8 PM on day 7: Lorenzo, the same day
     every 30     the director checks in. Not ticked by 8 PM that day: Lorenzo, the same day
   A skipped weekly coach message is flagged to the director by the Friday run (lib/contacts.js nudge), live since Dec 20.
   Notices are lines in the app. Nothing here writes to a family, charges or changes a plan. */
'use strict';
const S = require('./stripe'); const CAL = require('./calendar'); const T = require('./tryouts');
const LIVE_FROM = Date.parse('2026-12-23T05:00:00Z'); const SITE = 'https://proworld-coach-portal.web.app'; const HOUR = 3600000;
const STEPS = {
  waiver: { label: 'Waiver signed', who: 'Director', hint: 'A photo or a PDF. The start date is confirmed when the payment and the waiver are both in.' },
  welcome: { label: 'Welcome sent, with the video and the guide', who: 'Director', hint: 'The confirmation goes out by itself when they pay. The program video, the guide and the app page are not written yet.' },
  intro: { label: 'Intro call or meeting', who: 'Director', hint: 'The family chooses how.' },
  gift: { label: 'Gift package ready', who: 'Director', hint: 'The day before the first day.' },
  brief: { label: 'Coach has the player brief', who: 'By itself', hint: 'The coach gets it in the app the day before the first day.' },
  firstday: { label: 'First day: greeted by name, handed back to the parents', who: 'Coach', hint: 'A family that did a tryout skips the 20 minutes one on one.' },
  feedback: { label: 'First day: written feedback to the family', who: 'Director', hint: 'By 8:00 PM the same day.' },
  assessment: { label: 'Assessment created', who: 'Coach', hint: 'Inside the first 7 days. Ticks by itself when it is in the portal.' },
  plan: { label: 'Plan in the player portal', who: 'Coach', hint: 'Inside the first 7 days.' },
  reach: { label: 'The director went over it with the family', who: 'Director', hint: 'Inside the first 7 days: the assessment and the plan.' }
};
const WEEK = ['assessment', 'plan', 'reach'];
const etDay = (ms) => CAL.todayET(new Date(ms)); const etHour = (ms) => Number(new Intl.DateTimeFormat('en-US', { timeZone: CAL.TZ, hourCycle: 'h23', hour: '2-digit' }).format(new Date(ms)));
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')); const between = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);
const nice = (d) => { if (!isDate(d)) return 'no date'; const p = CAL.parts(d); return `${CAL.MONTHS[p.m]} ${p.d}`; };
const ok = (o, k) => !!(o.checks && o.checks[k] && o.checks[k].done); const link = `${SITE}/portal#/tryouts`;
const confirmed = (o) => o.paid === true && ok(o, 'waiver');
/* the check-in that is due: every 30 days from the first day; 0 before the first one */
const checkin = (o, today) => { const n = isDate(o.start) ? Math.floor(between(o.start, today) / 30) : 0; return n > 0 ? { n, due: CAL.addDays(o.start, 30 * n), done: !!(o.checkins && o.checkins['m' + n]) } : { n: 0, due: isDate(o.start) ? CAL.addDays(o.start, 30) : '', done: false }; };

async function open(db, now) {
  let n = 0; const led = (await db.collection('enrollments').where('at', '>=', LIVE_FROM).get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {}));
  for (const l of led) {
    if (!l.player || !l.done || !(l.kind === 'program' || (Array.isArray(l.days) && l.days.length)) || l.onboarding) continue;
    const ref = db.doc('onboarding/' + l.player); const had = await ref.get(); await db.doc('enrollments/' + l.id).set({ onboarding: true }, { merge: true }); if (had.exists) continue;
    const ps = await db.doc('players/' + l.player).get(); if (!ps.exists) continue; const p = ps.data() || {}; if (l.created !== true && Number(p.createdAt || 0) < LIVE_FROM) continue;     // already training here
    let tried = null; try { tried = (await db.collection('tryouts').get()).docs.map((d) => d.data() || {}).find((t) => t.status === 'came' && require('./health').sameChild(t.name, p.name)) || null; } catch (e) { tried = null; }
    const w = tried && tried.waiver && tried.waiver.path ? tried.waiver : null;
    await ref.set({ player: l.player, name: p.name || l.playerName || '', parent: l.parentName || '', program: require('./program').labelOf(p) || l.programShort || '', what: l.what || '', start: isDate(l.start) ? l.start : etDay(l.at), paid: true, paidAt: l.at, tried: !!tried, at: now, checks: w ? { waiver: { done: true, by: 'From the tryout', at: now } } : {}, waiver: w || null, told: {} });
    await db.doc('players/' + l.player).set({ startHeld: !w }, { merge: true }); n++;
  }
  if (n) { try { require('./coachcal')._reset(); } catch (e) { /* read again in five minutes */ } }
  return n;
}
async function sweep(db, deps) {
  const now = (deps && deps.now) || Date.now(); const today = etDay(now), h = etHour(now); const out = { opened: 0, told: 0, alerts: 0 }; out.opened = await open(db, now);
  const list = (await db.collection('onboarding').get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})).filter((o) => !o.closed); if (!list.length) return out;
  for (const o of list) {
    const told = o.told || {}; const ref = db.doc('onboarding/' + o.id); const mark = (p) => ref.set({ told: p }, { merge: true });
    const ps = await db.doc('players/' + o.player).get(); const p = ps.exists ? (ps.data() || {}) : null; if (!p || p.status === 'finished') { await ref.set({ closed: true }, { merge: true }); if (p && p.startHeld) await db.doc('players/' + o.player).set({ startHeld: false }, { merge: true }); continue; }
    const start = p.enroll && isDate(p.enroll.start) ? p.enroll.start : o.start; if (start !== o.start) { await ref.set({ start }, { merge: true }); o.start = start; }
    const dirs = () => T.directorsFor(db, p.group); const say = async (to, text) => { out.told += await T.tellAll(deps, to, text); }; const who = `${o.name}${o.program ? ' (' + o.program + ')' : ''}`;
    if (!told.team) { await mark({ team: now }); await say((await dirs()).concat([await T.gonzalo(db)]), `New family: ${who} is enrolled, first day ${nice(o.start)}.${o.parent ? ' Parent: ' + o.parent + '.' : ''}${ok(o, 'waiver') ? '' : ' The start date is confirmed when the signed waiver is in, inside 24 hours.'}\n${link}`); }
    if (!confirmed(o)) { if (now - Number(o.paidAt || o.at) >= 24 * HOUR && h >= 7 && !told.waiver) { await mark({ waiver: now }); await say((await dirs()).concat([await T.gonzalo(db)]), `Still no signed waiver for ${who}, 24 hours after the payment. The first day (${nice(o.start)}) is not confirmed and the player is on no roster.\n${link}`); } continue; }
    const left = between(today, o.start);                                                                 // days to the first day
    if (left === 1 && h >= 9 && !told.eve) {
      await mark({ eve: now }); const size = String((p.enroll && p.enroll.size) || p.size || '').trim();
      await say(await dirs(), `Tomorrow is the first day of ${who}. Prepare the gift package. ${size ? 'Size: ' + size + '.' : 'The size is not on file: ask the family.'}\n${link}`);
      const c = p.coach ? await T.person(db, p.coach) : '';
      if (c) { const days = require('./program').daysOf(p); let note = ''; try { const cf = (await db.collection('tryouts').get()).docs.map((d) => d.data() || {}).find((t) => t.coachForm && require('./health').sameChild(t.name, p.name)); note = cf ? `\nFrom the tryout: "${cf.coachForm.saw}"${cf.coachForm.flag ? ' Flag: ' + cf.coachForm.flag : ''}` : ''; } catch (e) { note = ''; }
        await say([c], `Player brief: ${who} starts with you tomorrow, ${nice(o.start)}.${o.parent ? ' Parents: ' + o.parent + '.' : ''}${days.length ? ' Days: ' + days.join(', ') + '.' : ''}${p.tier ? ' Level: ' + p.tier + '.' : ''}${o.tried ? ' They did a tryout, so no one on one intro.' : ' No tryout: 20 minutes one on one first.'}${note}\nInside 7 days: the assessment and the plan in the portal.\n${SITE}/portal#/p/${encodeURIComponent(o.player)}`); await ref.set({ checks: { brief: { done: true, by: 'The app', at: now } } }, { merge: true }); }
      else await say((await dirs()).concat([await T.gonzalo(db)]), `${who} starts tomorrow and has no coach yet, so nobody got the brief. Assign one on the Coach Board.\n${link}`);
    }
    const day = -left; if (day < 0) continue;
    if (!ok(o, 'assessment')) { let has = false; try { has = (await db.collection('assessments').where('playerId', '==', o.player).get()).docs.some((d) => Number((d.data() || {}).createdAt || (d.data() || {}).updatedAt || 0) >= Number(o.paidAt || 0)); } catch (e) { has = false; } if (has) { const c = { assessment: { done: true, by: 'The app', at: now } }; await ref.set({ checks: c }, { merge: true }); o.checks = Object.assign({}, o.checks, c); } }
    const openW = WEEK.filter((k) => !ok(o, k));
    if (day >= 7 && day < 14 && openW.length && (h >= 20 || day > 7) && !told.day7) { await mark({ day7: now }); out.alerts += await T.tellAll(deps, [await T.person(db, 'Lorenzo')], `Day 7 of ${who}: still open: ${openW.map((k) => STEPS[k].label.toLowerCase()).join(', ')}.${p.coach ? ' Coach: ' + p.coach + '.' : ' No coach.'}\n${link}`); }
    const c30 = checkin(o, today); const key = 'c' + c30.n;
    if (c30.n && !c30.done && c30.due === today) {
      if (h >= 9 && !told[key]) { await mark({ [key]: now }); await say(await dirs(), `The ${30 * c30.n} day check-in with the family of ${who} is today. Tick it when it is done.\n${link}`); }
      if (h >= 20 && !told[key + 'L']) { await mark({ [key + 'L']: now }); out.alerts += await T.tellAll(deps, [await T.person(db, 'Lorenzo')], `Missed: the ${30 * c30.n} day check-in with the family of ${who} was due today and is not ticked.\n${link}`); }
    }
  }
  return out;
}

/* ── the portal ── */
async function access(db, who) {
  if (who.owner) return { all: true }; const d = await db.doc('staff/' + who.email).get(); const r = d.exists ? (d.data() || {}) : {}; const pages = Array.isArray(r.pages) ? r.pages : ['coach-portal', 'tryouts'];
  if (r.active !== true || !(r.owner === true || ['tryouts', 'coach-portal', 'backend'].some((x) => pages.includes(x)))) throw S.err(403, 'access', 'Your access does not include this page.');
  return { all: r.owner === true || ['admin', 'director', 'desk'].includes(String(r.role || '').toLowerCase()), key: r.coachAs || String(r.name || '').split(' ')[0] };
}
async function act(db, who, body, deps) {
  body = body || {}; const a = await access(db, who); const now = (deps && deps.now) || Date.now(); const today = etDay(now); const CC = require('./coachcal'); const me = S.clean(who.name || who.email, 80);
  const mine = (p) => a.all || [p.coach, p.coach2, p.coach3].some((c) => c && CC.sameCoach(CC.fold(a.key), c));
  if (body.do === 'list') {
    const rows = []; for (const d of (await db.collection('onboarding').get()).docs) { const o = Object.assign({ id: d.id }, d.data() || {}); if (o.closed) continue; const ps = await db.doc('players/' + o.player).get(); const p = ps.exists ? (ps.data() || {}) : {}; if (!mine(p)) continue; const c = checkin(o, today);
      const week = between(o.start, today) > 7 && WEEK.every((k) => ok(o, k)) && c.n && c.done; if (week) continue;
      rows.push({ id: o.id, name: o.name, parent: a.all ? o.parent : '', program: o.program, coach: p.coach || '', start: o.start, confirmed: confirmed(o), tried: o.tried === true, checks: o.checks || {}, hasWaiver: !!(o.waiver && o.waiver.path), checkin: c, day: between(o.start, today) }); }
    return { steps: STEPS, week: WEEK, rows: rows.sort((x, y) => String(x.start).localeCompare(String(y.start))) };
  }
  const id = S.clean(body.id, 80); const ref = db.doc('onboarding/' + (id || '-')); const s = await ref.get(); if (!id || !s.exists) throw S.err(404, 'gone', 'This family is no longer on the list.'); const o = s.data() || {};
  const pr = db.doc('players/' + o.player); const p = ((await pr.get()).data()) || {}; if (!mine(p)) throw S.err(403, 'access', 'This player is not on your name.');
  if (body.do === 'waiver-open') { if (!(o.waiver && o.waiver.path)) throw S.err(404, 'waiver', 'No waiver on file.'); const [buf] = await T.fileOf(deps, o.waiver.path).download(); return { type: o.waiver.type, data: buf.toString('base64') }; }
  if (body.do === 'waiver') { const w = await T.saveWaiver(deps, 'enroll-' + id, body, now); await ref.set({ waiver: Object.assign(w, { by: me, at: now }), checks: { waiver: { done: true, by: me, email: who.email || '', at: now } } }, { merge: true }); if (o.paid === true) { await pr.set({ startHeld: false }, { merge: true }); CC._reset(); } return { ok: true, confirmed: o.paid === true }; }
  if (body.do === 'tick' || body.do === 'untick') {
    const k = String(body.step || ''); const on = body.do === 'tick';
    if (k === 'checkin') { const c = checkin(o, today); const n = c.n || 1; if (on && !c.n && between(o.start, today) < 0) throw S.err(409, 'early', 'The family has not started yet.'); await ref.set({ checkins: { ['m' + n]: on ? { by: me, at: now } : null } }, { merge: true }); return { ok: true }; }
    if (!STEPS[k]) throw S.err(400, 'step', 'Which step?'); if (on && k === 'waiver') throw S.err(409, 'waiver', 'Add the signed waiver first: a photo or a PDF.');
    await ref.set({ checks: { [k]: on ? { done: true, by: me, email: who.email || '', at: now } : { done: false, by: '', at: null } } }, { merge: true }); if (k === 'waiver') { await pr.set({ startHeld: true }, { merge: true }); CC._reset(); } return { ok: true };
  }
  throw S.err(400, 'do', 'Nothing to do.');
}
module.exports = { sweep, act, STEPS, WEEK, checkin, confirmed, LIVE_FROM };
