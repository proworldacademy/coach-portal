/* One brain for every assistant (Nov 21, 2026 — "connect both the AIs… it should be one AI learning everything").

   What the academy's assistants know lives here, once: the client app's "Ask ProWorld" reads it on every question, and the
   website's assistant (the concierge) reads the same text from GET /api/brain with the roster key, the way it reads the roster.

     settings/brain { notes, learned: [{ id, q, a, at, by }], open: [{ id, q, at, n, src }], at, by }   engine and owners only

   · the catalog (programs, camps, prices): lib/catalog.js, never typed twice
   · the policies: POLICIES below
   · notes: what management writes on the Dashboard ("What the AI knows")
   · learned: answers management taught it. A question an assistant could not answer lands in `open` (names taken out); an owner
     types the answer once and from then on every assistant gives it. That is how it learns: nothing it makes up is kept.

   Owners: GET /api/admin/brain, POST /api/admin/brain { action: save | teach | forget, … }.
   The website's assistant: GET /api/brain (X-Roster-Key) → { text, at }, and POST /api/brain/open { q } to hand in what it could not answer. */
'use strict';
const crypto = require('crypto');
const S = require('./stripe');
const CAT = require('./catalog');

const DOC = 'settings/brain';
const MAX_NOTES = 6000, MAX_LEARNED = 80, MAX_OPEN = 40;
/* one length for a taught answer, everywhere (owner, Dec 18, 2026): the box stops there, the engine keeps no more, the assistants read all of it */
const MAX_ANSWER = 500;
/* the make-up rule every assistant tells (owner, Dec 15, 2026); the hour is read from billing-rules.json so the app and the assistants never disagree */
const MK = (require('../billing-rules.json').makeup) || {}; const MK_H = Number(MK.cancel_by_hour) || 18; const MK_BY = `${MK_H % 12 === 0 ? 12 : MK_H % 12} ${MK_H < 12 ? 'AM' : 'PM'} the day before`;
/* The private rates (owner, Dec 16, 2026: "she can, because that is available in the app: anybody can pick a coach and see the price").
   The same list the booking sheet shows, read from billing-rules.json, so the assistants and the app never disagree. */
const PV = (require('../billing-rules.json').privates) || {};
const PRIVATE_RATES = (() => { const rows = (PV.by_coach || []).filter((c) => c && c.names && c.names[0] && c.hour_usd && c.test !== true).map((c) => `${c.names[0]} $${c.hour_usd}`); const base = Number(PV.hour_usd) || 0;
  return rows.length ? `Private lesson rates, per hour, by coach: ${rows.join(', ')}${base ? `; any other coach $${base}` : ''}. Thirty minutes is half the hour rate and 90 minutes is one and a half. The lesson is billed to the card on file after it is given, not at booking. You may state these rates when asked; state no other private price.` : 'The rate of a private lesson is handled by Admin: never state a price for a private.'; })();
const RATES_ON = (PV.by_coach || []).some((c) => c && c.names && c.names[0] && c.hour_usd && c.test !== true);
/* F-94 (Dec 18, 2026): asked for the slogan she had none to give. A fact about the academy, the same line the site footer shows. */
const TAGLINE = 'The academy\'s tagline (its slogan or motto) is "Individually built. Fully connected." Give it in exactly those words when asked.';
const POLICIES = `A session canceled in the app by ${MK_BY} becomes a make-up credit, to use on another day in the same month; a credit not used by the end of the month does not carry into the next month. A player who trains every day the program runs (five days a week) has no make-up day: a day missed is a day missed, like school. A session canceled later than that, or missed without canceling, is not credited; an exception (a week sick, for instance) is decided by Admin, case by case. ` + 'A private lesson is 30 minutes, one hour or 90 minutes and is booked at least 24 hours ahead; to change one inside 24 hours, write to Admin. ' + PRIVATE_RATES + ' Academics are not offered. Contact: info@proworldacademy.com, (561) 403-0008, 651 Egret Cir, Delray Beach, FL 33444.' + ' ' + TAGLINE;
const clip = (s, n) => String(s == null ? '' : s).replace(/[ \t]+/g, ' ').trim().slice(0, n);
const money = (n) => '$' + Number(n).toLocaleString('en-US');
const id = () => crypto.randomBytes(6).toString('hex');
let cache = { at: 0, data: null };

async function get(db, fresh) {
  if (!fresh && cache.data && Date.now() - cache.at < 60 * 1000) return cache.data;
  let d = {}; try { const s = await db.doc(DOC).get(); d = s.exists ? (s.data() || {}) : {}; } catch (e) { d = {}; }
  const data = { notes: String(d.notes || ''), learned: Array.isArray(d.learned) ? d.learned : [], open: Array.isArray(d.open) ? d.open : [], at: Number(d.at) || 0 };
  cache = { at: Date.now(), data }; return data;
}
const put = async (db, data, who) => { const out = { notes: data.notes, learned: data.learned, open: data.open, at: Date.now(), by: (who && who.email) || 'engine' }; await db.doc(DOC).set(out); cache = { at: 0, data: null }; return out; };

/* the academy's facts, from the catalog the enrollment page sells from */
function catalog(today) {
  const progs = CAT.PROGRAMS.filter((p) => !p.hidden).map((p) => {
    if (p.say) return `· ${p.say}`;   // the academy's own wording for a program whose published plans moved ahead of the billing lines
    const plans = (p.plans || []).filter((x) => x.monthly && !x.legacy).map((x) => `${x.label} ${money(x.monthly)} a month`).join('; ');
    const extra = [p.dropin ? `one session ${money(p.dropin.price)}` : '', p.trial ? `${p.trial.label} ${money(p.trial.price)}` : ''].filter(Boolean).join('; ');
    return `· ${String(p.name).split('|')[0].trim()} (${p.ages}; ${p.time}${Array.isArray(p.days) && p.days.length ? '; ' + p.days.join(' ') : ''}): ${[plans, extra].filter(Boolean).join('; ') || 'ask Admin for the plans'}`;
  });
  const camps = [];
  for (const g of CAT.campsComing(today)) for (const cid of g.ids) { const c = CAT.CAMPS.find((x) => x.id === cid); if (c) camps.push(`· [${c.id}] ${c.name} (${c.ages}; ${c.dates}): ${(c.options || []).filter((o) => !o.legacy).map((o) => `${o.label} ${money(o.price)}${o.by ? ' a ' + o.by : ''}`).join('; ')}`); }
  const court = CAT.COURTS && CAT.COURTS.hard ? `Court rental: ${money(CAT.COURTS.hard.price)} an hour for everybody, families in a program included; paid by card when it is reserved; canceled 24 hours or more before, it is refunded in full.` : '';
  return { progs, camps, court };
}

/* what every assistant is told, in one text */
function text(b, today) {
  const f = catalog(today); b = b || {};
  return [
    'PROGRAMS AND PRICES:\n' + f.progs.join('\n'),
    f.camps.length ? 'CAMPS COMING UP (the id is in brackets):\n' + f.camps.join('\n') : 'No camp is on sale right now.',
    f.court,
    'POLICIES: ' + POLICIES,
    b.notes ? 'NOTES FROM MANAGEMENT (these win over anything above when they differ):\n' + clip(b.notes, MAX_NOTES) : '',
    (b.learned || []).length ? 'ANSWERS MANAGEMENT TAUGHT (give these when the question matches):\n' + b.learned.slice(0, MAX_LEARNED).map((x) => `· Q: ${clip(x.q, 200)}\n  A: ${clip(x.a, MAX_ANSWER)}`).join('\n') : '',
    /* F-93 (Dec 16, 2026): answers written before the owners allowed the rates still said "prices come from Admin", and a note or a taught answer
       wins over the list, so she kept refusing. The owners' rule is said last, where it is read last. */
    RATES_ON && (b.notes || (b.learned || []).length) ? 'PRIVATE LESSON RATES, THE RULE IN FORCE (owners, Dec 16, 2026): when someone asks what a private lesson costs, state the rates by coach from POLICIES. A note or a taught answer above that says private prices come from Admin, are handled by Admin or cannot be quoted was written before this rule and no longer applies. A note or a taught answer that gives a different rate for a named coach still wins for that coach.' : ''
  ].filter(Boolean).join('\n\n');
}

/* HOW SURE THE ASSISTANT WAS (owner, Dec 17, 2026; shown on the Dashboard since Dec 20). The website's assistant rates every answer
   1 to 7: how much of the family's question it answered, correctly, from facts it has. 1-2 red (could not answer, passed it on),
   3-5 yellow (part of it), 6-7 green (all of it and sure). It comes with the question (`confidence`), is kept as `conf`, is shown to
   the owners only and never to a family. It changes no answer here. */
const confOf = (v) => { const n = Math.round(Number(v)); return n >= 1 && n <= 7 ? n : 0; };
const colorOf = (n) => !n ? '' : n <= 2 ? 'red' : n <= 5 ? 'yellow' : 'green';
const keyOf = (q) => String(q || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/* a test line, not a family (the bots test the channels with lines that say TEST) */
const isTest = (q) => /\btest\b/i.test(String(q || ''));
/* F-153 (Dec 21, 2026): what families asked arrives from the assistants as text. Some of it came HTML-escaped ("10 &amp; Under", "Samuel\\'s"), some carried
   the assistant's own note to itself ("[Context for you, not from them: ...]"), and a team ticket ("APPROVE ... WORDING (S-51)?") sat in the list as if a
   family had asked it. The text is cleaned when it is kept and when it is shown; a team ticket is not a family's question and is left out. */
const tidyQ = (q) => String(q == null ? '' : q).replace(/&amp;/gi, '&').replace(/&(?:#0*39|#x0*27|apos|rsquo);/gi, "'").replace(/&quot;/gi, '"').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&nbsp;/gi, ' ').replace(/\\(['"])/g, '$1')
  .replace(/\[\s*context for you[^\]]*\]/gi, ' ').replace(/\s+/g, ' ').trim();
/* F-166 (Dec 22, 2026): when the team answers a family in Slack, the website's assistant hands it in as one line,
   "Family asked: ... || Team answered in #olivia-help: ...", so the owners can teach it. It was shown raw. It is two things: the family's
   question, and what the team answered (offered as the answer to approve). */
const teamSplit = (q) => { const m = /^\s*family asked:\s*([\s\S]*?)\s*\|\|\s*team answered(?: in #?[\w-]+)?:\s*([\s\S]*)$/i.exec(String(q == null ? '' : q)); return m ? { q: tidyQ(m[1]), team: tidyQ(m[2]) } : null; };
const shownQ = (q) => { const t = teamSplit(q); return t && t.q ? t.q : tidyQ(q); };
const isInternal = (q) => { const t = String(q || ''); return /\(S-\d+\)/.test(t) || /^\s*approve\b[^?]*\b(wording|handoff)\b/i.test(t) || !tidyQ(t); };
/* a question an assistant could not answer: kept once, counted when it comes back */
async function wonder(db, q, src, conf) {
  if (isInternal(q)) return { ok: false }; q = clip(tidyQ(q), 240); if (q.length < 6) return { ok: false };
  const b = await get(db, true); const key = q.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); const open = b.open.slice();
  const had = open.find((x) => String(x.q || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === key);
  const c = confOf(conf);
  if (had) { had.n = (Number(had.n) || 1) + 1; had.at = Date.now(); if (c) had.conf = c; } else open.unshift(Object.assign({ id: id(), q, at: Date.now(), n: 1, src: src === 'web' ? 'web' : 'app' }, c ? { conf: c } : {}));
  await put(db, { notes: b.notes, learned: b.learned, open: open.slice(0, MAX_OPEN) }, null); return { ok: true };
}

async function admin(db, who, body) {
  body = body || {}; const act = S.clean(body.action, 20); const b = await get(db, true);
  if (act === 'save') { const notes = String(body.notes || '').replace(/\r/g, '').trim(); if (notes.length > MAX_NOTES) throw S.err(400, 'long', 'That is too long: keep it under ' + MAX_NOTES + ' characters.'); await put(db, { notes, learned: b.learned, open: b.open }, who); }
  else if (act === 'teach') { const q = clip(body.q, 240), a = clip(body.a, MAX_ANSWER + 1); if (!q || !a) throw S.err(400, 'what', 'The question and the answer.'); if (a.length > MAX_ANSWER) throw S.err(400, 'long', 'That answer is too long: keep it under ' + MAX_ANSWER + ' characters, or press Clean up.');
    const learned = [{ id: id(), q, a, at: Date.now(), by: who.email }].concat(b.learned).slice(0, MAX_LEARNED); await put(db, { notes: b.notes, learned, open: b.open.filter((x) => x.id !== S.clean(body.id, 20)) }, who); }
  else if (act === 'forget') { const k = S.clean(body.id, 20); await put(db, { notes: b.notes, learned: b.learned.filter((x) => x.id !== k), open: b.open.filter((x) => x.id !== k) }, who); }
  else throw S.err(400, 'action', 'Which action?');
  return view(db);
}
/* The weekly review (Nov 22, 2026). What families asked the two assistants in the last seven days, read from assistantLog (the client
   app writes it on every question; the website's assistant hands its questions in through `note`). Names, e-mails and numbers were
   taken out before anything was written. Nothing here is made up by a model: questions are sorted into subjects by their words. */
const TOPICS = [
  ['Prices and billing', /price|cost|how much|fee|\$|pay|bill|invoice|charge|refund|discount|card/i],
  ['Camps', /camp|thanksgiving|winter break|spring break|summer/i],
  ['Private lessons', /private|lesson|1 on 1|one on one/i],
  ['Schedule and days', /schedule|what time|when|hours|days|calendar|session|today|tomorrow|week/i],
  ['Not coming and make-ups', /absen|not coming|can.?t make|cannot make|miss|sick|make.?up|away|travel/i],
  ['Courts', /court|rent|reserve/i],
  ['Programs and signing up', /program|enroll|sign.?up|join|try.?out|trial|level|group|after.?school|full.?time|10 ?(&|and)? ?under/i],
  ['Coaches and reports', /coach|report|assessment|progress|feedback/i]
];
const topicOf = (q) => { for (const t of TOPICS) if (t[1].test(q)) return t[0]; return 'Other'; };
/* a question the website's assistant was asked: logged for the review, never shown to anyone but the owners */
async function note(db, body) {
  const q = clip((body || {}).q, 240); if (q.length < 3) return { ok: false };
  const ch = ['web', 'whatsapp', 'instagram', 'sms', 'messenger'].includes(String((body || {}).channel)) ? String(body.channel) : 'web';
  const c = confOf((body || {}).confidence);
  await db.collection('assistantLog').add(Object.assign({ at: Date.now(), day: require('./calendar').todayET(), q, a: '', action: body.handed === true ? 'request' : '', took: 0, src: 'web', channel: ch }, c ? { conf: c } : {})); return { ok: true };
}
async function review(db, now) {
  now = now || Date.now(); const day = 864e5; const from = now - 7 * day, before = from - 7 * day; const rows = [];
  try { (await db.collection('assistantLog').where('at', '>=', before).get()).docs.forEach((d) => { const x = d.data() || {}; if (Number(x.at) <= now) rows.push(x); }); } catch (e) { /* an empty week */ }
  const wk = rows.filter((x) => x.at >= from), prev = rows.filter((x) => x.at < from);
  const by = new Map(); wk.forEach((x) => { const t = topicOf(String(x.q || '')); if (!by.has(t)) by.set(t, { topic: t, n: 0, admin: 0, ex: [] }); const o = by.get(t); o.n++; if (x.action === 'request') o.admin++; if (o.ex.length < 3 && x.q && !o.ex.includes(x.q)) o.ex.push(x.q); });
  const acts = {}; wk.forEach((x) => { if (x.action) acts[x.action] = (acts[x.action] || 0) + 1; });
  const days = {}; wk.forEach((x) => { const k = new Date(x.at).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'America/New_York' }); days[k] = (days[k] || 0) + 1; });
  const busiest = Object.keys(days).sort((a, b) => days[b] - days[a])[0] || '';
  const b = await get(db, true); const open = (b.open || []).filter((o) => Number(o.at) >= from);
  const sent = wk.filter((x) => x.action === 'request');
  /* asked for a person, most recent: no test lines, and the same message once */
  const seen = new Set(); const sentEx = []; sent.slice().reverse().forEach((x) => { const k = keyOf(x.q); if (!x.q || isTest(x.q) || isInternal(x.q) || seen.has(k) || sentEx.length >= 5) return; seen.add(k); sentEx.push(shownQ(x.q)); });
  /* how sure it was this week: the share of red, yellow and green among the answers that came with a score */
  const rated = wk.filter((x) => confOf(x.conf)); const cc = { red: 0, yellow: 0, green: 0 }; rated.forEach((x) => { cc[colorOf(confOf(x.conf))]++; });
  const conf = { rated: rated.length, red: cc.red, yellow: cc.yellow, green: cc.green, avg: rated.length ? Math.round(rated.reduce((n, x) => n + confOf(x.conf), 0) / rated.length * 10) / 10 : null };
  return { from, to: now, total: wk.length, app: wk.filter((x) => x.src !== 'web').length, web: wk.filter((x) => x.src === 'web').length, before: prev.length,
    toAdmin: sent.length, toAdminEx: sentEx, conf, booked: (acts.private || 0) + (acts.court || 0) + (acts.camp || 0) + (acts.program || 0), actions: acts,
    topics: Array.from(by.values()).sort((x, y) => y.n - x.n), busiest, unanswered: open.map((o) => ({ q: shownQ(o.q), n: o.n || 1, src: o.src })), unansweredAll: (b.open || []).length, taught: (b.learned || []).filter((l) => Number(l.at) >= from).length };
}
/* One line for the Monday note to the owners. */
function headline(r) { return `AI review, last 7 days: ${r.total} question${r.total === 1 ? '' : 's'} (${r.app} in the app, ${r.web} on the website and messages), ${r.toAdmin} sent to Admin, ${r.unansweredAll} waiting for an answer from you. Open the Dashboard.`; }
async function view(db) { const b = await get(db, true);
  /* the score of an open question: its own, or the one the same question carried in the log of the last 30 days */
  const byQ = new Map(); if ((b.open || []).some((o) => !confOf(o.conf))) { try { (await db.collection('assistantLog').where('at', '>=', Date.now() - 30 * 864e5).get()).docs.forEach((d) => { const x = d.data() || {}; const c = confOf(x.conf); if (c) { const k = keyOf(x.q); const h = byQ.get(k); if (!h || x.at > h.at) byQ.set(k, { at: x.at, c }); } }); } catch (e) { /* no scores */ } }
  const open = (b.open || []).filter((o) => !isInternal(o.q)).map((o) => { const c = confOf(o.conf) || (byQ.get(keyOf(o.q)) || {}).c || 0; const t = teamSplit(o.q); return Object.assign({}, o, { q: t && t.q ? t.q : tidyQ(o.q) }, t && t.q && t.team ? { team: t.team } : {}, c ? { conf: c, color: colorOf(c) } : {}); });
  return { notes: b.notes, learned: b.learned, open, at: b.at, max: MAX_NOTES, maxAnswer: MAX_ANSWER }; }

module.exports = { tidyQ, teamSplit, shownQ, isInternal, confOf, colorOf, isTest, get, text, catalog, wonder, admin, view, note, review, headline, topicOf, POLICIES, TAGLINE, MAX_ANSWER, _reset: () => { cache = { at: 0, data: null }; } };
