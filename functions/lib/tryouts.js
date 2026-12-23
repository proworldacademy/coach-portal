/* TRYOUTS, STEP BY STEP (owners, Dec 21 and 22, 2026; project pages claude/app-prompt-tryouts-onboarding.md and app-priority-dec22.md).

   A tryout is booked in Pipedrive (by Gonzalo or by Olivia). Olivia's feed `GET /api/tryouts` lists the ones that are set; the engine
   reads it every ten minutes with the roster key in a header and keeps one document per tryout, tryouts/pd_<feed id>, the same
   collection the Try-outs page has always shown. What a person typed is never overwritten; the day and time follow Pipedrive.

   sync     new, moved, taken out (gone from the feed for two hours before its day: one bad read cancels nothing)
   sweep    who is told, once each: the group's directors when a tryout is set or moved; the same-day gate; one reminder an hour after
            the session to whoever has not done their part
   act      every tick from the portal: who and when come from the sign-in, not from the page
   Same-day gate: for a tryout booked for the same day, practical information, waiver and coach must be ticked, or it does not run.
   No-show or rain: Olivia is told (`POST /api/tryouts`) and makes Gonzalo the task to set a new day.
   Notices are lines in the app (TEAM.direct, with the phone's push). Nothing here writes to a family. */
'use strict';
const S = require('./stripe');
const CAL = require('./calendar');
const NOTIFY = require('./notify');

const URL_DEFAULT = 'https://proworld-concierge.vercel.app/api/tryouts';
const SITE = 'https://proworld-coach-portal.web.app';
const BUCKET = 'proworld-coach-portal.firebasestorage.app';
let fetchImpl = (...a) => fetch(...a);
const HOUR = 3600000;

/* the programs as the website names them; `group` is where the child stands on the Coach Board until a person says otherwise */
const PROGRAMS = { u4: { label: 'U4', group: 'u10' }, u8: { label: 'U8', group: 'u10' }, u10: { label: 'U10', group: 'u10' }, afterschool: { label: 'Afterschool', group: 'as' }, u14: { label: 'U14 Performance', group: 'ft' }, itf: { label: 'ITF & Pro Team', group: 'ft' } };
const ARRIVAL = 'There is a large parking lot on site. Families meet at the tennis courts.';                 // owners, Dec 22, 2026
/* who directs which group when the Coach Board has nobody set for it (management, Nov 17, 2026; the same table as lib/family.js) */
const GROUP_DIRECTORS = { ft: ['Tonio', 'Nico'], as: ['Nico', 'Kamryn'], u10: ['Kamryn'], tour: ['Nico', 'Tonio'] };
const STEPS = ['confirmed', 'intro', 'callset', 'contacted', 'forms', 'coach', 'dayconfirm', 'director', 'report', 'feedback', 'decision'];
const GATE = { confirmed: 'practical information sent', forms: 'waiver signed', coach: 'coach assigned' };
const STATUS = ['planned', 'came', 'no-show', 'rain', 'cancelled'];

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const etDay = (ms) => CAL.todayET(new Date(ms));
const hm = (ms) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: CAL.TZ, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return p.hour + ':' + p.minute; };
const hours = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || '')); return m ? Number(m[1]) + Number(m[2]) / 60 : null; };
const nowH = (ms) => hours(hm(ms));
const say = (t) => { const h = hours(t); if (h == null) return ''; const H = Math.floor(h), M = Math.round((h - H) * 60); return `${((H + 11) % 12) + 1}:${String(M).padStart(2, '0')} ${H >= 12 ? 'PM' : 'AM'}`; };
const when = (t) => { if (!isDate(t.date)) return 'no day yet'; const p = CAL.parts(t.date); return `${CAL.MONTHS[p.m]} ${p.d}${t.time ? ' at ' + say(t.time) : ', time not set'}`; };
const done = (t, id) => !!(t && t.checks && t.checks[id] && t.checks[id].done);
const statusOf = (t) => (STATUS.includes(t.status) ? t.status : 'planned');
const link = (t) => `${SITE}/portal#/t/${encodeURIComponent(t.id)}`;

/* "Sofia, 9 (10 & Under Tennis (U10))" is Sofia, 9 years old, U10 */
function readPlayer(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim(); const name = s.split(/[,(]/)[0].trim(); const a = /(?:^|[\s,])(\d{1,2})(?=\s*(?:\(|,|$|y))/i.exec(s.slice(name.length)); const age = a ? Number(a[1]) : 0; let program = '';
  if (/\bu ?4\b|4 ?(&|and) ?under|\btots\b/i.test(s)) program = 'u4'; else if (/\bu ?8\b/i.test(s)) program = 'u8'; else if (/\bu ?10\b|10 ?(&|and) ?under/i.test(s)) program = 'u10';
  else if (/after ?school/i.test(s)) program = 'afterschool'; else if (/\bu ?14\b/i.test(s)) program = 'u14'; else if (/\bitf\b|pro team|full ?time/i.test(s)) program = 'itf';
  else if (age && age <= 4) program = 'u4'; else if (age && age <= 7) program = 'u8'; else if (age && age <= 10) program = 'u10';
  return { name: name || 'Name to add', age: age >= 2 && age <= 60 ? age : 0, program };
}
/* when the session ends, by the clock of the program: afterschool 6:30 PM, 10 & Under 6:00 PM, a morning one hour and a half, else two hours */
function endH(t) {
  const h = hours(t.time); if (h == null) return null;
  if (t.group === 'as' && h >= 15) return Math.max(18.5, h + 1); if (t.group === 'u10') return h >= 15 ? Math.max(18, h + 1) : h + 1.5; return h + 2;
}
const sameDay = (t) => isDate(t.date) && !!t.bookedAt && etDay(t.bookedAt) === t.date;
const gateMissing = (t) => Object.keys(GATE).filter((k) => !done(t, k));
const blocked = (t) => sameDay(t) && gateMissing(t).length > 0;

/* ── who is told ── */
async function directorsFor(db, group) {
  const CONTACTS = require('./contacts'); let g = {}; try { const x = await db.doc('groups/' + (group || '-')).get(); g = x.exists ? (x.data() || {}) : {}; } catch (e) { g = {}; }
  const set = Array.isArray(g.directors) && g.directors.length ? g.directors : Array.isArray(g.notify) ? g.notify : null;
  if (set) return [...new Set(set.map((e) => String(e || '').toLowerCase()).filter((e) => e.includes('@')))];
  const idx = await CONTACTS.staffIndex(db); return [...new Set((GROUP_DIRECTORS[group] || []).map((n) => CONTACTS.staffFor(idx, n)).filter(Boolean).map((s) => s.email))];
}
async function person(db, name) { const CONTACTS = require('./contacts'); const s = CONTACTS.staffFor(await CONTACTS.staffIndex(db), name); return s ? s.email : ''; }
const gonzalo = (db) => person(db, 'Gonzalo');                                                               // the admissions side of every tryout is his
async function tellAll(deps, emails, text) { let n = 0; for (const e of [...new Set(emails.filter(Boolean))]) { try { if (deps && deps.tell) { await deps.tell(e, text); n++; } } catch (err) { /* the next one */ } } return n; }

/* ── the feed ── */
async function call(db, method, body) {
  const s = await NOTIFY.settings(db, true); const key = String(s.rosterKey || ''); if (key.length < 16) throw S.err(503, 'feed_off', 'The roster key is not on file yet.');
  let r; try { r = await fetchImpl(process.env.TRYOUTS_URL || URL_DEFAULT, { method, headers: Object.assign({ 'X-Roster-Key': key, accept: 'application/json' }, body ? { 'content-type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined }); }
  catch (e) { throw S.err(502, 'olivia', 'Olivia did not answer in time.'); }
  let j = null; try { j = await r.json(); } catch (e) { j = null; }
  if (!r.ok || !j || j.ok === false) throw S.err(502, 'olivia', (j && j.error) || 'Olivia could not be read (' + r.status + ').'); return j;
}
const pdUrl = (u) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:' && /(^|\.)pipedrive\.com$/i.test(x.hostname) ? x.href : ''; } catch (e) { return ''; } };

async function sync(db, deps) {
  const now = (deps && deps.now) || Date.now(); const today = etDay(now); const out = { feed: 0, added: 0, moved: 0, cancelled: 0, back: 0 };
  const j = await call(db, 'GET'); const list = (Array.isArray(j.tryouts) ? j.tryouts : []).slice(0, 200).filter((x) => x && /^d?\d{1,15}$/.test(String(x.id)) && isDate(x.date)); out.feed = list.length;
  const snap = await db.collection('tryouts').get(); const have = snap.docs.map((d) => Object.assign({ id: d.id }, d.data() || {})); const seen = new Set();
  for (const x of list) {
    const pid = String(x.id); seen.add(pid); const at = Date.parse(x.at) || 0; const time = x.timeSet !== false && at ? hm(at) : ''; const date = at ? etDay(at) : x.date; const r = readPlayer(x.player);
    const pd = { id: pid, date, time, url: pdUrl(x.pipedrive), player: S.clean(x.player, 160), practicalMessage: String(x.practicalMessage || '').slice(0, 1500), practicalSent: x.practicalSent === true, introDraft: String(x.directorIntroDraft || '').slice(0, 900), missingSince: 0, readAt: now };
    let t = have.find((h) => h.pd && String(h.pd.id) === pid);
    /* one a person already typed for the same child and day is the same tryout: Pipedrive is attached to it, nothing is doubled */
    if (!t) t = have.find((h) => !h.pd && h.date === date && statusOf(h) === 'planned' && r.name !== 'Name to add' && (require('./health').sameChild(h.name, r.name) || String(h.name || '').trim().toLowerCase().split(' ')[0] === r.name.toLowerCase()));
    if (!t) {
      const program = PROGRAMS[r.program] ? r.program : ''; const booked = Date.parse(x.preparedAt) || now;
      const doc = { name: r.name, age: r.age || null, born: '', program, group: program ? PROGRAMS[program].group : '', coach: '', date, time, parent: S.clean(x.parent, 80), phone: '', email: '', level: '', source: 'Pipedrive', notes: '', status: 'planned', outcome: '', checks: {}, createdAt: now, bookedAt: Math.min(booked, now), updatedAt: now, by: 'Pipedrive', pd };
      if (pd.practicalSent) doc.checks.confirmed = { done: true, by: 'Olivia', at: now };
      await db.doc('tryouts/pd_' + pid).set(doc); out.added++; continue;
    }
    const patch = { pd }; const old = t.pd || {};
    if (t.pd && (old.date !== date || old.time !== time)) { Object.assign(patch, { date, time, updatedAt: now }); if (date !== old.date) patch.checks = { dayconfirm: { done: false, by: '', at: null } }; out.moved++; }
    if (pd.practicalSent && !done(t, 'confirmed')) patch.checks = Object.assign(patch.checks || {}, { confirmed: { done: true, by: 'Olivia', at: now } });
    if (statusOf(t) === 'cancelled' && t.statusBy === 'Pipedrive') { Object.assign(patch, { status: 'planned', statusBy: 'Pipedrive', statusAt: now }); out.back++; }
    if (!t.bookedAt) patch.bookedAt = t.createdAt || now;
    await db.doc('tryouts/' + t.id).set(patch, { merge: true });
  }
  /* gone from the feed before its day: cancelled or closed in Pipedrive. Waits two hours, because a failed read there comes back as an empty list. */
  for (const t of have) { if (!t.pd || !t.pd.id || seen.has(String(t.pd.id)) || statusOf(t) !== 'planned' || !(t.date > today)) continue;
    const since = Number(t.pd.missingSince) || 0; if (!since) { await db.doc('tryouts/' + t.id).set({ pd: { missingSince: now } }, { merge: true }); continue; }
    if (now - since < 2 * HOUR) continue;
    await db.doc('tryouts/' + t.id).set({ status: 'cancelled', statusBy: 'Pipedrive', statusAt: now, updatedAt: now }, { merge: true }); out.cancelled++;
    if (t.told && t.told.directors) await tellAll(deps, await directorsFor(db, t.group), `Tryout taken out: ${t.name}, ${when(t)}. It was cancelled in Pipedrive.`); }
  return out;
}

/* ── who is told, once each ── */
const LIVE_FROM = '2026-12-22';                                                                               // nothing older is chased
async function sweep(db, deps) {
  const now = (deps && deps.now) || Date.now(); const today = etDay(now), h = nowH(now); const out = { directors: 0, gate: 0, reminders: 0, olivia: 0 };
  const snap = await db.collection('tryouts').get(); const list = snap.docs.map((d) => Object.assign({ id: d.id }, d.data() || {}));
  for (const t of list) { const st = statusOf(t); const told = t.told || {}; const mark = (p) => db.doc('tryouts/' + t.id).set({ told: p }, { merge: true });
    if (!isDate(t.date) || t.date < LIVE_FROM) continue;
    if (st === 'planned' && t.date >= today && Number(t.createdAt) >= Date.parse(LIVE_FROM + 'T05:00:00Z')) {
      const key = [t.date, t.time || '', t.group || ''].join('|');
      if (told.key !== key) {
        const dirs = t.group ? await directorsFor(db, t.group) : []; const moved = !!told.directors;
        const head = `${moved ? 'Tryout changed' : 'New tryout'}: ${t.name}${t.age ? ', ' + t.age : ''}${PROGRAMS[t.program] ? ' (' + PROGRAMS[t.program].label + ')' : ''}, ${when(t)}.${t.parent ? ' Parent: ' + t.parent + '.' : ''}`;
        const gate = sameDay(t) ? ` It is today: it only runs with ${Object.values(GATE).join(', ')}.` : '';
        await mark({ key, directors: dirs.length > 0 });                                                       // marked first: never twice
        if (dirs.length) { out.directors += await tellAll(deps, dirs, `${head}${gate}\nThree things to do: send your intro, schedule and make the call, get the waiver and assign the coach.\n${link(t)}`); }
        else { out.directors += await tellAll(deps, [await gonzalo(db)], `${head}${gate}\nNo group yet, so no director was told. Open it and pick the program.\n${link(t)}`); }
      }
    }
    const start = hours(t.time);
    if (st === 'planned' && t.date === today && start != null && h >= start - 0.5 && h < start + 0.5 && blocked(t) && told.gate !== t.date) {
      await mark({ gate: t.date }); out.gate += await tellAll(deps, (await directorsFor(db, t.group)).concat([await gonzalo(db)]), `The tryout of ${t.name} (${when(t)}) does not run today. Still missing: ${gateMissing(t).map((k) => GATE[k]).join(', ')}.\n${link(t)}`);
    }
    /* one hour after the session: whoever still owes something gets one line, and only one */
    const end = endH(t);
    if (['planned', 'came'].includes(st) && t.date === today && end != null && h >= end + 1 && h < 21 && told.follow !== t.date && !blocked(t)) {
      const owe = []; if (!t.coachForm && !done(t, 'report') && t.coach) { const c = await person(db, t.coach); if (c) owe.push([c, 'your three lines about the player']); }
      if (!done(t, 'feedback')) for (const d of await directorsFor(db, t.group)) if (!owe.some((o) => o[0] === d)) owe.push([d, 'the written feedback to the family, by 8:00 PM']);
      await mark({ follow: t.date }); for (const [e, what] of owe) out.reminders += await tellAll(deps, [e], `Do not forget to follow up on the try-out. ${t.name}: ${what}.\n${link(t)}`);
    }
    /* Olivia did not answer when a no-show or rain was marked: tried again for a day */
    if (t.pd && t.pd.id && t.reschedule && t.reschedule.ok === false && now - Number(t.reschedule.at || 0) < 24 * HOUR && ['no-show', 'rain'].includes(st)) { const r = await toOlivia(db, t, st, now); if (r.ok) out.olivia++; }
  }
  return out;
}
async function toOlivia(db, t, st, now) {
  const first = (t.reschedule && t.reschedule.at) || now; let r = { ok: false, why: '' };
  try { await call(db, 'POST', { id: t.pd.id, outcome: st === 'rain' ? 'rain' : 'noshow' }); r = { ok: true }; } catch (e) { r = { ok: false, why: String(e.message || '').slice(0, 160) }; }
  await db.doc('tryouts/' + t.id).set({ reschedule: { ok: r.ok, at: first, why: r.why || '' } }, { merge: true }); return r;
}

/* ── the portal's buttons ── */
async function access(db, who) {
  if (who.owner) return { all: true, director: true };
  const d = await db.doc('staff/' + who.email).get(); const r = d.exists ? (d.data() || {}) : {}; const pages = Array.isArray(r.pages) ? r.pages : ['coach-portal', 'tryouts'];
  if (r.active !== true || !(r.owner === true || ['tryouts', 'coach-portal', 'backend'].some((p) => pages.includes(p)))) throw S.err(403, 'access', 'Your access does not include Try-outs.');
  return { director: r.owner === true || ['admin', 'director'].includes(String(r.role || '').toLowerCase()) };
}
async function info(db) { let d = {}; try { const x = await db.doc('settings/tryoutInfo').get(); d = x.exists ? (x.data() || {}) : {}; } catch (e) { d = {}; }
  const p = {}; for (const k of Object.keys(PROGRAMS)) { const v = (d.programs || {})[k] || {}; p[k] = { label: PROGRAMS[k].label, text: v.text || '', bring: v.bring || '', pdf: v.pdf || '', byName: v.byName || '', at: v.at || 0, ready: !!(v.text && v.bring) }; }
  return { arrival: d.arrival || ARRIVAL, programs: p }; }
const TYPES = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/webp': 'webp' };
const fileOf = (o, path) => (o && o.file ? o.file(path) : new (require('@google-cloud/storage').Storage)().bucket(BUCKET).file(path));

/* a signed waiver: a photo or a PDF, in the app's private storage. No page reads it there; only this engine hands it to the team. */
async function saveWaiver(o, key, body, now) {
  const ext = TYPES[String(body.type || '')]; if (!ext) throw S.err(400, 'type', 'A photo or a PDF of the signed waiver.'); const buf = Buffer.from(String(body.data || ''), 'base64');
  if (buf.length < 200) throw S.err(400, 'empty', 'That file is empty.'); if (buf.length > 7 * 1024 * 1024) throw S.err(413, 'big', 'That file is too big. 7 MB at most.');
  const path = `waivers/${key}/${now}.${ext}`; await fileOf(o, path).save(buf, { contentType: body.type, resumable: false, metadata: { cacheControl: 'private, no-store' } }); return { path, type: body.type };
}

async function act(db, who, body, deps) {
  body = body || {}; const a = await access(db, who); const now = (deps && deps.now) || Date.now(); const me = S.clean(who.name || who.email, 80); const what = String(body.do || '');
  if (what === 'info') return Object.assign({ can: a.director }, await info(db));
  if (what === 'info-save') {
    if (!a.director) throw S.err(403, 'director', 'The directors, Admin and the owners write the practical information.');
    if (body.program === 'arrival') { await db.doc('settings/tryoutInfo').set({ arrival: S.clean(body.text, 400) || ARRIVAL }, { merge: true }); return Object.assign({ can: true }, await info(db)); }
    if (!PROGRAMS[body.program]) throw S.err(400, 'program', 'Which program?'); const pdf = String(body.pdf || '').trim(); if (pdf && !/^https:\/\/\S{4,400}$/.test(pdf)) throw S.err(400, 'pdf', 'The PDF is a link that starts with https://');
    await db.doc('settings/tryoutInfo').set({ programs: { [body.program]: { text: String(body.text || '').trim().slice(0, 1500), bring: S.clean(body.bring, 400), pdf, by: who.email || '', byName: me, at: now } } }, { merge: true }); return Object.assign({ can: true }, await info(db));
  }
  const id = String(body.id || ''); if (!/^[A-Za-z0-9_-]{3,60}$/.test(id)) throw S.err(400, 'id', 'Which try-out?');
  const ref = db.doc('tryouts/' + id); const s = await ref.get(); if (!s.exists) throw S.err(404, 'gone', 'This try-out is no longer here.'); const t = Object.assign({ id }, s.data() || {});
  const set = (p) => ref.set(Object.assign({ updatedAt: now }, p), { merge: true }); const tick = (k, on) => ({ [k]: on ? { done: true, by: me, email: who.email || '', at: now } : { done: false, by: '', at: null } });

  if (what === 'tick' || what === 'untick') {
    const k = String(body.step || ''); if (!STEPS.includes(k)) throw S.err(400, 'step', 'Which step?');
    if (what === 'tick' && k === 'forms' && !(t.waiver && t.waiver.path)) throw S.err(409, 'waiver', 'Add the signed waiver first: a photo or a PDF.');
    if (what === 'tick' && k === 'coach' && !String(t.coach || '').trim()) throw S.err(409, 'coach', 'Pick the coach first, under Edit details.');
    if (what === 'tick' && k === 'callset') throw S.err(400, 'call', 'Set the day and time of the call.');
    if (what === 'tick' && k === 'report' && !t.coachForm) throw S.err(409, 'form', 'The coach writes the three lines below; that ticks this step.');
    await set({ checks: tick(k, what === 'tick') });
    if (what === 'tick' && k === 'coach') { const c = await person(db, t.coach); if (c && c !== who.email) await tellAll(deps, [c], `You have a tryout: ${t.name}${t.age ? ', ' + t.age : ''}, ${when(t)}.${t.level ? ' Level: ' + t.level + '.' : ''}${t.notes ? '\n' + S.clean(t.notes, 400) : ''}\nRight after the session, write your three lines here:\n${link(t)}`); }
    return { ok: true };
  }
  if (what === 'call') { if (!isDate(body.date) || hours(body.time) == null) throw S.err(400, 'when', 'Pick the day and the time of the call.'); await set({ callAt: { date: body.date, time: String(body.time).slice(0, 5) }, checks: tick('callset', true) }); return { ok: true }; }
  if (what === 'waiver') {
    const w = await saveWaiver(deps, id, body, now); await set({ waiver: Object.assign(w, { by: me, at: now }), checks: tick('forms', true) }); return { ok: true };
  }
  if (what === 'waiver-open') { if (!(t.waiver && t.waiver.path)) throw S.err(404, 'waiver', 'No waiver on file.'); const [buf] = await fileOf(deps, t.waiver.path).download(); return { type: t.waiver.type, data: buf.toString('base64') }; }
  if (what === 'status') {
    const v = String(body.status || ''); if (!STATUS.includes(v)) throw S.err(400, 'status', 'Came, no-show, rain or cancelled.');
    if (v === 'came' && blocked(t)) throw S.err(409, 'blocked', 'Booked for the same day, so it only runs with everything ticked. Missing: ' + gateMissing(t).map((k) => GATE[k]).join(', ') + '.');
    await set({ status: v, statusBy: me, statusAt: now }); if (!['no-show', 'rain'].includes(v)) return { ok: true };
    if (t.reschedule && t.reschedule.ok) return { ok: true, gonzalo: true, again: true };
    if (t.pd && t.pd.id) { const r = await toOlivia(db, t, v, now); return { ok: true, gonzalo: r.ok, why: r.why || '' }; }
    const n = await tellAll(deps, [await gonzalo(db)], `Set a new day: the tryout of ${t.name} (${when(t)}) ${v === 'rain' ? 'was rained out' : 'did not happen, the player did not come'}.${t.parent ? ' Parent: ' + t.parent + (t.phone ? ', ' + t.phone : '') + '.' : ''}\n${link(t)}`);
    await set({ reschedule: { ok: n > 0, at: now, why: '' } }); return { ok: true, gonzalo: n > 0 };
  }
  if (what === 'coachform') {
    const saw = S.clean(body.saw, 600), flag = S.clean(body.flag, 300), group = PROGRAMS[body.program] ? body.program : ''; if (!saw || !group) throw S.err(400, 'lines', 'Write what you saw and pick the group you recommend.');
    if (blocked(t)) throw S.err(409, 'blocked', 'Booked for the same day, so it only runs with everything ticked. Missing: ' + gateMissing(t).map((k) => GATE[k]).join(', ') + '.');
    const again = !!t.coachForm; await set({ coachForm: { saw, program: group, flag, by: me, at: now }, joinGroup: PROGRAMS[group].group, status: 'came', statusBy: statusOf(t) === 'came' ? t.statusBy || me : me, statusAt: t.statusAt || now, checks: tick('report', true) });
    const dirs = (await directorsFor(db, t.group)).filter((e) => e !== who.email); const line = `${again ? 'Updated: ' : ''}${me} on the tryout of ${t.name}: "${saw}" Recommended: ${PROGRAMS[group].label}.${flag ? ' Flag: ' + flag : ''}`;
    await tellAll(deps, dirs, `${line}\nThe written feedback goes to the family by 8:00 PM today.\n${link(t)}`); await tellAll(deps, [await gonzalo(db)].filter((e) => e !== who.email), `${line}\nYour answer to the family is due tomorrow before noon.\n${link(t)}`);
    return { ok: true };
  }
  throw S.err(400, 'do', 'Nothing to do.');
}

module.exports = { sync, sweep, act, info, readPlayer, endH, blocked, gateMissing, sameDay, directorsFor, gonzalo, person, tellAll, saveWaiver, fileOf, PROGRAMS, GATE, STEPS, ARRIVAL, _useFetch: (f) => { fetchImpl = f || ((...a) => fetch(...a)); } };
